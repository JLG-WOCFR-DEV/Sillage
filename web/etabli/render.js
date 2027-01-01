// Picture of the workbench: each body is one card that draws its outline from a distance, the water is a field of soft spots,
// and radiance.js (shared with Sillage) spreads the light of the lamps through all of it.
import { makeRadiance } from "../radiance.js";
import { MAX_BODIES } from "./world.js";
import { SPOT, SPOT_TOP, SURFACE, KINDS } from "./water.js";
import { MAX_LINES } from "./optics.js";
import { GRID, drawCells } from "./cells.js";
import { CUTS } from "./breaking.js";
import { FIELD } from "./form.js";
import { NECK, LONG, BASKET, mouldWall } from "./shapes.js";
import { makeSmoke } from "./smoke.js";
import { LIMIT as EMBERS } from "./embers.js";

const CARDS = 2 * MAX_BODIES, FLOATS = 40, SLOTS = 96, PUFFS = 4600, SKIN = 60000, COLUMNS = 400;
const shader = /* wgsl */ `
// map: metres of the left top corner, metres seen across and down; room: pixels, floor (or 99), time. The rest are the choices of image.js:
// light: glowing objects, opacity of the bodies, shadow on the wall, detail · water: relief, clearness, reflections, exposure · tone: contrast, saturation, dark corners
struct View { map: vec4f, room: vec4f, light: vec4f, water: vec4f, tone: vec4f } // tone.w: seconds the smoke is late
struct Skin { at: vec2f, rest: vec2f, burnt: vec2f } // in the scene, at rest, share burnt and share on fire
struct Card { place: vec4f, look: vec4f, tint: vec4f, state: vec4f, grid: vec4f, eaten: vec4f, cut: array<vec4f, ${CUTS / 2}> } // x y cos sin · kind p0 p1 p2 · colour, material · glow, wet (how much the wind feeds it when it burns), seed + 2 × reach, mark (+ 4 when it burns, + share burnt, or for a jelly how much it still looks like syrup) · grid of cells.js: left top corner, size of a cell (for a sponge: how squeezed it is) · its layer + 1 or 0, cells across and down, number of cuts · for each cut of breaking.js: angle, distance
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> cards: array<Card>;
@group(0) @binding(2) var<storage, read> drops: array<Drop>;
@group(0) @binding(3) var field: texture_2d<f32>;
@group(0) @binding(4) var smooth_: sampler;
@group(0) @binding(5) var lit: texture_2d<f32>;
@group(0) @binding(6) var scene: texture_2d<f32>;
@group(0) @binding(7) var medium: texture_2d<f32>;
@group(0) @binding(8) var shade: texture_2d<f32>;
@group(0) @binding(9) var<storage, read> puffs: array<Puff>;
@group(0) @binding(10) var<storage, read> rays: array<Ray>;
@group(0) @binding(11) var beams: texture_2d<f32>;
@group(0) @binding(12) var fire: texture_2d<f32>;
@group(0) @binding(13) var solid: texture_2d<f32>; // 1 on a body
@group(0) @binding(14) var stain: texture_2d<f32>; // dye of the water, share of oil
@group(0) @binding(15) var mist: texture_2d<f32>; // steam and smoke of smoke.js: how much, the dark part of it, its heat
@group(0) @binding(16) var<storage, read> pools: array<vec4f>; // first column, width, number · then for each column: top, bottom, agitation, 1 for melted matter · dye

@group(0) @binding(17) var cells: texture_2d_array<f32>; // of the bodies that burn or have burnt: matter, black, embers
@group(0) @binding(18) var mistLight: texture_2d<f32>; // smoke before the workshop light, glow of the fire
@group(0) @binding(19) var mistSpeed: texture_2d<f32>;
@group(0) @binding(21) var<storage, read> skin: array<Skin>; // corners of the soft bodies
@group(0) @binding(20) var<storage, read> grains: array<vec4f>; // embers: x, y, half size, heat in 255 parts + number

const TAU = 6.2831853; const SURFACE = ${SURFACE};
const CALM = 0.35; // light patterns under still water
const THIN = 0.25; // what a thin piece stops of the light
fn hash(p: vec2f) -> f32 { var q = fract(vec3f(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
fn noise(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2f(1.0, 0.0)), u.x), mix(hash(i + vec2f(0.0, 1.0)), hash(i + vec2f(1.0, 1.0)), u.x), u.y);
}
fn screen(p: vec2f) -> vec4f { let q = (p - view.map.xy) / view.map.zw; return vec4f(q.x * 2.0 - 1.0, 1.0 - 2.0 * q.y, 0.0, 1.0); }
fn corner(n: u32) -> vec2f { return vec2f(f32(n & 1u), f32(n >> 1u)) * 2.0 - 1.0; }

// ---- Water: soft spots that add up, with the depth and the foam of each drop.
struct Drop { // stain: dye and 1 for oil, or colour and 2 for what has melted; foam: below zero, how clear the melted matter is
  at: vec2f, speed: vec2f, strength: f32, depth: f32, foam: f32, alone: f32, stain: vec4f }
struct Spot { @builtin(position) pos: vec4f, @location(0) at: vec2f, @location(1) @interpolate(flat) look: vec3f, @location(2) @interpolate(flat) stain: vec4f }
struct Pool { @location(0) field: vec4f, @location(1) stain: vec4f }
@vertex fn vsSpot(@builtin(vertex_index) n: u32, @builtin(instance_index) i: u32) -> Spot {
  // A drop alone in the air stretches along its way.
  let d = drops[i]; let c = corner(n); let speed = length(d.speed); let way = select(vec2f(0.0, 1.0), d.speed / max(speed, 1e-4), speed > 0.1); let long = 1.0 + d.alone * min(0.11 * speed, 0.9);
  return Spot(screen(d.at + (way * c.y * long + vec2f(-way.y, way.x) * c.x / sqrt(long)) * ${SPOT.toFixed(4)}), c, vec3f(d.strength, d.depth, d.foam), d.stain);
}
@fragment fn fsSpot(s: Spot) -> Pool { let w = max(1.0 - dot(s.at, s.at), 0.0); let k = w * w * s.look.x; let melted = step(1.5, s.stain.a); return Pool(vec4f(1.0, s.look.y, s.look.z, melted) * k, vec4f(s.stain.rgb, s.stain.a * (1.0 - melted)) * k); }

// ---- Rays of the projectors, on half the size: soft lines that add up, so that the light is bright where they meet.
struct Ray { ends: vec4f, tint: vec4f }
struct Beam { @builtin(position) pos: vec4f, @location(0) side: f32, @location(1) @interpolate(flat) tint: vec3f, @location(2) at: vec2f }
@vertex fn vsRay(@builtin(vertex_index) n: u32, @builtin(instance_index) i: u32) -> Beam {
  let r = rays[i]; let c = corner(n); let along = r.ends.zw - r.ends.xy; let way = along / max(length(along), 1e-5);
  let p = mix(r.ends.xy, r.ends.zw, c.x * 0.5 + 0.5) + vec2f(-way.y, way.x) * c.y * 0.026; return Beam(screen(p), c.y, r.tint.rgb, p);
}
@fragment fn fsRay(b: Beam) -> @location(0) vec4f {
  let soft = 1.0 - b.side * b.side; let dust = 0.72 + 0.56 * noise(b.at * 3.0 + vec2f(view.room.w * 0.12, view.room.w * 0.07));
  return vec4f(b.tint * soft * soft * dust * 0.042, 0.0);
}

// ---- Fire and bubbles: soft cards behind the bodies.
struct Puff { place: vec4f, state: vec4f } // x, y, half width, half height · kind (0 flame, 1 flame of oil, plus what its height lacks to that of a burner, and how much it leans in place of the seed; 2 bubble, 3 light on a surface, 4 ember: their colour follows), seed, strength (flame: free metres above), flame: 1 when nothing stops it
struct Soft { @builtin(position) pos: vec4f, @location(0) at: vec2f, @location(1) @interpolate(flat) i: u32 }
@vertex fn vsPuff(@builtin(vertex_index) n: u32, @builtin(instance_index) i: u32) -> Soft { let c = corner(n); let p = puffs[i].place; return Soft(screen(p.xy + c * p.zw), c, i); }
@fragment fn fsPuff(s: Soft) -> Two {
  let p = puffs[s.i]; let kind = u32(p.state.x); let seed = p.state.y; let t = view.room.w; let r = length(s.at);
  if (kind == 5u) { // a ball of burning mist, eaten by the air as it gets old (p.state.z)
    let q = p.place.xy + s.at * p.place.zw; let old = p.state.z; let n = 0.62 * noise(q * 4.2 + vec2f(0.6 * seed, t * 3.2)) + 0.38 * noise(q * 10.0 + vec2f(1.1 * seed, t * 6.0));
    let full = 1.15 * (1.0 - r * r) + 1.5 * n - 0.72 - 0.75 * old; let hot = clamp(full * (1.25 - 0.8 * old), 0.0, 1.0);
    let c = mix(vec3f(0.92, 0.24, 0.03), mix(vec3f(1.0, 0.46, 0.07), vec3f(1.0, 0.86, 0.46), smoothstep(0.45, 0.95, hot)), smoothstep(0.05, 0.45, hot)) * 1.25;
    return Two(vec4f(c, 0.88 * smoothstep(0.02, 0.62, full) * smoothstep(1.0, 0.60, old)), vec4f(vec3f(1.0, 0.36, 0.08) * 0.10 * hot * view.light.x, 0.0));
  }
  if (kind == 6u) { // the shock of a blast: a thin ring that goes away (p.state.z: its age, 0 to 1)
    let old = p.state.z; let wide = mix(0.16, 0.05, old); let ring = smoothstep(wide, 0.0, abs(r - 1.0 + wide)); return Two(vec4f(vec3f(1.0, 0.95, 0.86), 0.38 * ring * ring * (1.0 - old) * (1.0 - old)), vec4f(0.0));
  }
  if (kind > 2u) { let soft = max(1.0 - r * r, 0.0); return Two(vec4f(p.state.yzw, select(0.0, soft * soft, kind == 4u)), vec4f(p.state.yzw * soft * soft * view.light.x, 0.0)); }
  if (kind == 2u) {
    let a = smoothstep(1.0, 0.86, r) * (0.18 + 0.72 * smoothstep(0.55, 0.85, r)) + 0.7 * smoothstep(0.30, 0.0, length(s.at - vec2f(-0.35, -0.40)));
    return Two(vec4f(vec3f(0.86, 0.97, 1.0), min(a, 1.0) * p.state.z), vec4f(0.0));
  }
  // A flame here only gives its light: burning() draws it.
  let soft = max(1.0 - r * r, 0.0); return Two(vec4f(0.0), vec4f(vec3f(1.0, 0.33, 0.07) * 0.085 * soft * (0.7 + 0.6 * noise(vec2f(p.place.x * 13.0, t * 4.0))) * view.light.x, 0.0));
}
// The gas of each flame: how much, and, over blue, its height above the burner (green) and how much it leans (alpha). The share of oil goes in the free place of the beams. Hot air goes on above. Under a pan it spreads along the metal.
@vertex fn vsGas(@builtin(vertex_index) n: u32, @builtin(instance_index) i: u32) -> Soft {
  let p = puffs[i]; let c = corner(n); let low = p.place.y + p.place.w;
  // p.state.z is measured along the flame, which leans with the wind.
  let along = p.state.z * (0.5 - 0.5 * c.y) / length(vec2f(1.0, p.state.y));
  return Soft(screen(vec2f(p.place.x + c.x * (p.place.z * 2.2 + 0.24) + along * p.state.y, low - along)), c, i);
}
struct Gas { @location(0) gas: vec4f, @location(1) oil: vec4f }
@fragment fn fsGas(s: Soft) -> Gas {
  let p = puffs[s.i]; let share = 0.5 - 0.5 * s.at.y; let small = fract(p.state.x);
  // A body that burns has smaller flames, without the blue base of the gas.
  let up = share * p.state.z / (1.0 - small) + min(small, 0.2);
  let across = s.at.x * (p.place.z * 2.2 + 0.24) / (p.place.z * mix(1.0 + 1.2 * smoothstep(0.55, 1.0, share), 1.47, p.state.w));
  let w = max(1.0 - across * across, 0.0) * select(1.0, smoothstep(0.0, 0.28, share * p.state.z), small > 0.0); let side = max(1.0 - s.at.x * s.at.x, 0.0); let air = side * side; let low = smoothstep(1.7, 1.2, up);
  return Gas(vec4f(w * w * low, air * up, air, air * p.state.y), vec4f(0.0, 0.0, 0.0, air * step(1.0, p.state.x)));
}

// ---- Bodies.
struct Body { @builtin(position) pos: vec4f, @location(0) at: vec2f, @location(1) @interpolate(flat) i: u32, @location(2) burnt: vec2f }
@vertex fn vsBody(@builtin(vertex_index) n: u32, @builtin(instance_index) i: u32) -> Body {
  let c = cards[i]; let q = corner(n) * (floor(c.state.z) * 0.01 + 0.06);
  let s = q * select(vec2f(1.0), c.grid.zw, c.tint.w == 20.0); // a squeezed sponge: the same picture, flatter
  return Body(screen(c.place.xy + vec2f(s.x * c.place.z - s.y * c.place.w, s.x * c.place.w + s.y * c.place.z)), q, i, vec2f(0.0));
}
// A soft body: the same picture, stretched by the grid of soft.js.
@vertex fn vsSoft(@builtin(vertex_index) n: u32, @builtin(instance_index) i: u32) -> Body { let s = skin[n]; return Body(screen(s.at), s.rest, i, s.burnt); }
// Between the two sides of a mould: its back wall, seen through.
const WALL = array(${mouldWall(1, 1).map(([x, y]) => `vec2f(${x.toFixed(4)}, ${y.toFixed(4)})`).join(", ")});
fn behind(p: vec2f, size: vec2f) -> bool {
  var wall = WALL; var inside = false; let q = vec2f(abs(p.x), p.y) / size;
  for (var k = 0u; k < ${mouldWall(1, 1).length - 1}u; k++) { let a = wall[k]; let b = wall[k + 1u]; if ((a.y > q.y) != (b.y > q.y) && q.x < a.x + (q.y - a.y) / (b.y - a.y) * (b.x - a.x)) { inside = !inside; } }
  return inside;
}
fn sector(p: vec2f, n: f32, shift: f32) -> vec2f { let part = TAU / n; let a = (fract(atan2(p.y, p.x) / part + shift) - 0.5) * part; return length(p) * vec2f(cos(a), sin(a)); }
// x: distance to the outline (negative inside), y: distance to a hollow part drawn darker.
fn distanceTo(p: vec2f, look: vec4f) -> vec2f {
  let r = length(p);
  switch u32(look.x) {
    case 0u, 12u, 14u: { let q = abs(p) - look.yz; return vec2f(length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0), 9.0); }
    case 1u: { return vec2f(r - look.y, 9.0); }
    case 2u: { return vec2f(sector(p, look.z, 0.0).x - look.y * cos(0.5 * TAU / look.z), 9.0); }
    case 3u: {
      var q = sector(p, 5.0, 0.5); q.y = abs(q.y);
      let dent = look.z * vec2f(cos(TAU / 10.0), sin(TAU / 10.0)); let e = dent - vec2f(look.y, 0.0);
      return vec2f(dot(q - vec2f(look.y, 0.0), normalize(vec2f(e.y, -e.x))), 9.0);
    }
    case 4u: { return vec2f(abs(r - 0.5 * (look.y + look.z)) - 0.5 * (look.y - look.z), 9.0); }
    case 5u: { let q = sector(p, look.z, 0.5); return vec2f(min(r - 0.16 * look.y, max(abs(q.y) - look.w, q.x - look.y)), 9.0); }
    case 7u: { // link of a chain: an open ring, or a bar when seen from the side
      let out = length(vec2f(max(abs(p.x) - look.y + look.z, 0.0), p.y)) - look.z;
      return vec2f(select(abs(out + 0.020) - 0.020, out, look.w > 0.5), 9.0);
    }
    case 15u: { let m = 0.5 * (look.z + look.w); return vec2f(length(vec2f(max(abs(p.x - m) - 0.5 * (look.w - look.z), 0.0), p.y)) - 0.026, 9.0); } // fuse: what is left of it
    case 16u: { let t = p.y / look.z; return vec2f(max((abs(p.x) - look.y * (1.0 - 0.18 * t * t)) * 0.95, abs(p.y) - look.z), 9.0); } // keg
    case 17u: { // lid: a plate, a knob, two lips
      let q = vec2f(abs(p.x), p.y); let plate = length(max(abs(p) - look.yz + 0.03, vec2f(0.0))) - 0.03; let lip = max(abs(q.x - look.y + 0.19) - 0.04, max(-p.y, p.y - look.z - 0.12));
      let knob = max(abs(p.x) - 0.115 + 0.15 * (p.y + look.z + 0.05), max(p.y, -p.y - look.z - 0.10)); return vec2f(min(min(plate, lip), knob), 9.0);
    }
    case 18u: { // boiler: a tank with a neck, and the dial on its shoulder
      let t = look.w; let q = vec2f(abs(p.x), p.y); let hole = ${NECK.half.toFixed(3)}; let out = hole + 2.0 * t;
      let tank = length(max(abs(p) - look.yz + 0.07, vec2f(0.0))) - 0.07; let inside = length(max(abs(p) - look.yz + 2.0 * t + 0.04, vec2f(0.0))) - 0.04;
      let neck = max(abs(q.x - 0.5 * (hole + out)) - t, max(-p.y - look.z - ${NECK.high.toFixed(3)}, p.y + look.z - 2.0 * t)); let shell = max(max(tank, -inside), -max(q.x - hole, p.y));
      let dial = p - vec2f(0.66 * look.y, -look.z - 0.20); return vec2f(min(min(shell, neck), min(length(dial) - 0.155, max(abs(dial.x) - 0.03, max(-dial.y, dial.y - 0.22)))), 9.0);
    }
    case 21u: { // cell: a can and its button
      let can = length(max(abs(p) - look.yz + 0.03, vec2f(0.0))) - 0.03; return vec2f(min(can, max(abs(p.x - look.y - 0.02) - 0.03, abs(p.y) - 0.4 * look.z)), 9.0);
    }
    case 22u: { // lamp: a globe on a screw
      let y = p.y / look.y; let foot = max(abs(p.x) - look.y * (0.46 + 0.02 * sin(y * 28.0)), abs(p.y - 1.22 * look.y) - 0.43 * look.y); let neck = max(abs(p.x) - look.y * (0.46 + 0.35 * smoothstep(1.0, 0.55, y)), max(0.5 * look.y - p.y, p.y - 0.9 * look.y));
      return vec2f(min(min(r - look.y, neck), foot), 9.0);
    }
    case 23u: { return vec2f(r - look.y, 9.0); } // motor
    case 29u: { // mould: two sides of the same bent wall, see mouldWall in shapes.js
      let q = vec2f(abs(p.x), p.y); var wall = WALL; var near = 9.0;
      for (var k = 0u; k < ${mouldWall(1, 1).length - 1}u; k++) { let a = wall[k] * look.yz; let along = wall[k + 1u] * look.yz - a; near = min(near, length(q - a - along * clamp(dot(q - a, along) / dot(along, along), 0.0, 1.0))); }
      return vec2f(near - look.w, 9.0);
    }
    case 27u: { return vec2f(length(vec2f(max(abs(p.x) - look.y, 0.0), p.y)) - look.z, 9.0); } // wire
    case 28u: { // blade: a wedge, and its handle
      let q = abs(p.x); let wedge = max(max(q - look.y, (q - (p.y + look.z) / 7.0) * 0.99), p.y - 0.5 * look.z); let grip = length(max(abs(p - vec2f(0.0, 0.75 * look.z)) - vec2f(2.0 * look.y, 0.25 * look.z) + 0.03, vec2f(0.0))) - 0.03; return vec2f(min(wedge, grip), 9.0);
    }
    case 24u, 25u, 26u: { return vec2f(length(max(abs(p) - look.yz + 0.03, vec2f(0.0))) - 0.03, 9.0); } // switch, coil, magnet
    case 19u: { // balloon, and its knot
      let q = vec2f(p.x, select(p.y, p.y / ${LONG}, p.y > 0.0)); let k = p.y - ${LONG} * look.y;
      return vec2f(min(length(q) - look.y, max(abs(p.x) * 0.9 - 0.55 * (k + 0.02), k - 0.07)), 9.0);
    }
    case 20u: { // hot-air balloon: envelope, ropes, burner, basket
      let a = look.y; let q = vec2f(abs(p.x), p.y); let line = dot(q, vec2f(0.841, 0.541)); let cloth = max(select(line, r, q.x * 0.541 > q.y * 0.841) - a, p.y - 1.35 * a);
      let w = ${BASKET.w} * a; let h = ${BASKET.h} * a; let b = vec2f(q.x, p.y - ${BASKET.y} * a); let wall = max(max(b.x - w, abs(b.y) - h), -max(b.x - w + 0.06, b.y - h + 0.06));
      let up = vec2f(0.30 * a, 1.33 * a); let along = vec2f(w - 0.02, ${BASKET.y} * a - h) - up; let t = clamp(dot(q - up, along) / dot(along, along), 0.0, 1.0); let rope = length(q - up - along * t) - 0.012;
      let e = abs(vec2f(p.x, p.y - 1.72 * a)); let gas = min(max(e.x - 0.12 * a, e.y - 0.035 * a), max(e.x - 0.355 * a, e.y - 0.010));
      return vec2f(min(min(cloth, wall), min(rope, gas)), 9.0);
    }
    case 10u: { // lens: two arcs, cut by the rim
      let q = abs(p); let deep = sqrt(look.w * look.w - look.y * look.y);
      return vec2f(max(length(vec2f(q.x - look.z + deep, q.y)) - look.w, q.y - look.y), 9.0);
    }
    case 11u: { // projector: a body with fins behind, and a wide mouth
      let mouth = abs(p - vec2f(0.72 * look.y, 0.0)) - vec2f(0.28 * look.y, look.z); let back = abs(p + vec2f(0.22 * look.y, 0.0)) - vec2f(0.72 * look.y, 0.74 * look.z);
      let fin = max(abs(fract(p.x / 0.09) - 0.5) * 0.09 - 0.018, p.x + 0.25 * look.y);
      return vec2f(min(max(mouth.x, mouth.y), max(max(back.x, back.y), -max(fin, 0.52 * look.z - abs(p.y)))), 9.0);
    }
    case 13u: { // fan: motor, then a cage with a rim
      let motor = length(max(abs(p + vec2f(0.45 * look.y, 0.0)) - vec2f(0.50 * look.y, 0.26 * look.z), vec2f(0.0))) - 0.05 * look.y;
      let cage = length(max(abs(p - vec2f(0.45 * look.y, 0.0)) - vec2f(0.30 * look.y, look.z - 0.25 * look.y), vec2f(0.0))) - 0.25 * look.y;
      return vec2f(min(motor, cage), 9.0);
    }
    case 8u, 9u: { // pan or burner: a bottom and two sides
      let t = look.w; let q = vec2f(abs(p.x), p.y);
      let foot = abs(q - vec2f(0.0, look.z - t)) - vec2f(look.y, t) + 0.02; let side = abs(q - vec2f(look.y - t, 0.0)) - vec2f(t, look.z) + 0.02;
      var d = min(length(max(foot, vec2f(0.0))) + min(max(foot.x, foot.y), 0.0), length(max(side, vec2f(0.0))) + min(max(side.x, side.y), 0.0)) - 0.02;
      // The gas comes out of small slots.
      if (look.x > 8.5) { let slot = abs(vec2f((fract(p.x / 0.12) - 0.5) * 0.12, p.y - look.z + 2.0 * t)) - vec2f(0.014, 0.05); d = max(d, -max(max(slot.x, slot.y), q.x - look.y + 3.0 * t)); }
      return vec2f(d, 9.0);
    }
    default: { // gear: same numbers as gearSizes in shapes.js
      let m = look.y; let pitch = 0.5 * m * look.z; let root = pitch - 1.15 * m; let tip = pitch + 0.85 * m;
      let q = sector(p, look.z, 0.5); let half_ = 0.25 * 3.14159265 * m - 0.07 * m + 0.36397 * (pitch - q.x);
      let tooth = max(max((abs(q.y) - half_) * 0.94, q.x - tip), 0.8 * root - q.x);
      let spoke = sector(p, 5.0, 0.5);
      let hollow = max(max(r - (root - 0.75 * m), 0.20 * root + 0.4 * m - r), 0.42 * m - abs(spoke.y));
      return vec2f(min(r - root, tooth), hollow);
    }
  }
}
// ---- Materials: a colour and a height, in metres, at a place of the body.
fn fbm(p: vec2f) -> f32 { return 0.55 * noise(p) + 0.28 * noise(p * 2.03 + 17.0) + 0.17 * noise(p * 4.1 + 5.0); }
// Details finer than a pixel fade out instead of flickering.
fn fine(perMetre: f32) -> f32 { return 1.0 - smoothstep(0.35, 0.8, perMetre * view.map.w / view.room.y); }
// Bricks. x: distance to the joint, y: a number for each brick, z: 1 where joints are filled with mortar.
fn bricks(p: vec2f, look: vec4f, seed: f32) -> vec3f {
  var size = vec2f(0.17, 0.085); var many = vec2f(9.0); var g = p / (2.0 * size) + 40.0;
  if (look.x < 0.5) { many = max(round(look.yz / vec2f(0.30, 0.15)), vec2f(1.0)); size = look.yz / many; g = (p / look.yz * 0.5 + 0.5) * many; }
  g.x += select(0.0, 0.5, many.x > 1.5 && (i32(floor(g.y)) & 1) == 1);
  let away = size - abs(fract(g) - 0.5) * 2.0 * size;
  // Worn edges, never straight.
  return vec3f(min(away.x, away.y) - 0.014 * noise((p + seed) * 26.0), hash(floor(g) + seed * 91.0), select(0.0, 1.0, many.x * many.y > 1.5));
}
// Wood is cut along its length: along each blade of a wheel, around a ring.
fn alongGrain(p: vec2f, look: vec4f) -> vec2f {
  if (look.x == 5.0) { return sector(p, look.z, 0.5) + vec2f(0.0, floor(atan2(p.y, p.x) / TAU * look.z + 0.5) * 0.37); }
  if (look.x == 4.0) { return vec2f(abs(atan2(p.y, p.x)) * 0.5 * (look.y + look.z), length(p)); }
  return select(p, p.yx, look.x < 0.5 && look.z > look.y);
}
fn height(kind: u32, p: vec2f, look: vec4f, seed: f32) -> f32 {
  let q = p + seed * 37.0;
  switch kind {
    case 0u: { return 0.0009 * noise(q * vec2f(3.0, 70.0)) * fine(70.0); }
    case 1u: { return 0.0022 * noise((alongGrain(p, look) + seed * 37.0) * vec2f(5.0, 60.0)) * fine(60.0); }
    case 2u: { return 0.0005 * noise(q * 45.0) * fine(45.0); }
    case 4u: { return 0.006 * noise(q * 4.0); }
    case 5u: { let g = abs(fract(vec2f(p.x + p.y, p.x - p.y) * 8.0) - 0.5); return 0.0025 * smoothstep(0.02, 0.14, min(g.x, g.y)) + 0.0012 * noise(q * 30.0) * fine(30.0); }
    case 6u: { return 0.022 * fbm(q * 7.0) + 0.004 * noise(q * 40.0) * fine(40.0); }
    case 7u: { let b = bricks(p, look, seed); return 0.016 * smoothstep(0.0, 0.022, b.x) + 0.005 * fbm(q * 17.0) - 0.004 * smoothstep(0.70, 0.86, noise(q * 27.0)); }
    case 12u: { return 0.006 * noise(q * 5.0) + 0.0016 * noise(q * 19.0) * fine(19.0); }
    case 13u: { return 0.005 * noise(q * 3.5); }
    case 20u: { return -0.007 * smoothstep(0.62, 0.84, noise(q * 15.0)) * fine(15.0) - 0.004 * smoothstep(0.60, 0.82, noise(q * 34.0 + 5.0)) * fine(34.0); }
    case 19u: { return -0.006 * smoothstep(0.62, 0.82, noise(q * 24.0)) * fine(24.0); }
    default: { return 0.0; }
  }
}
fn matter(kind: u32, p: vec2f, at: vec2f, look: vec4f, tint: vec3f, seed: f32) -> vec3f {
  let q = p + seed * 37.0;
  switch kind {
    case 0u: { // brushed steel: fine lines, and wide reflections that stay in place while the body moves
      let shine = 0.5 + 0.5 * sin(at.x * 2.3 + at.y * 3.1 + 2.0 * noise(at * 1.3));
      return tint * (0.74 + 0.30 * shine + 0.16 * (noise(q * vec2f(3.0, 70.0)) - 0.5) * fine(70.0));
    }
    case 1u: { // wood: growth rings that bend round a knot, stained rather than painted
      let g = alongGrain(p, look); let r = g + seed * 37.0;
      let e = (g - vec2f(seed - 0.5, fract(seed * 7.3) - 0.5) * 0.7 * max(look.y, look.z)) * vec2f(7.0, 15.0); let knot = exp(-dot(e, e));
      let ring = fract(g.y * 9.0 + 1.5 * noise(r * vec2f(1.3, 3.5)) + 1.3 * knot + seed * 5.0);
      let late = smoothstep(0.10, 0.80, ring) * (1.0 - smoothstep(0.88, 1.0, ring));
      let stain = mix(tint, vec3f(0.62, 0.40, 0.20), 0.42);
      return stain * (1.12 - 0.34 * late + 0.22 * (noise(r * vec2f(6.0, 60.0)) - 0.5) * fine(60.0)) * mix(vec3f(1.0), vec3f(0.42, 0.34, 0.30), knot * knot * 0.9);
    }
    case 4u: { // glaze over clay, with iron specks
      let cell = floor(q * 30.0); let speck = smoothstep(0.32, 0.18, length(fract(q * 30.0) - 0.3 - 0.4 * hash(cell))) * step(0.93, hash(cell + 3.0));
      return mix(tint * (0.94 + 0.12 * fbm(q * 3.0)), vec3f(0.34, 0.24, 0.17), 0.6 * speck * fine(30.0));
    }
    case 5u: { return tint * (1.10 + 0.30 * fbm(q * 5.0)); }
    case 6u: { // granite: patches, light and dark grains, a few dark veins
      let grain_ = hash(floor(q * 48.0)); let vein = 1.0 - smoothstep(0.0, 0.022, abs(noise(q * 2.1) - 0.5));
      return tint * (0.80 + 0.72 * fbm(q * 4.0)) * (1.0 + (0.45 * step(0.93, grain_) - 0.35 * step(grain_, 0.09)) * fine(48.0)) * (1.0 - 0.38 * vein);
    }
    case 7u: { // fired clay: each brick has its own firing, soot, pits and lime
      let b = bricks(p, look, seed);
      var clay = tint * mix(vec3f(0.98, 0.88, 0.92), vec3f(1.38, 1.55, 1.40), b.y);
      clay *= 0.84 + 0.36 * fbm(q * 8.0);
      clay = mix(clay, vec3f(0.34, 0.18, 0.15), 0.45 * smoothstep(0.60, 0.80, fbm(q * 3.1 + 40.0)));
      clay = mix(clay, vec3f(0.80, 0.72, 0.64), 0.28 * smoothstep(0.60, 0.80, fbm(q * 5.3 + 11.0)));
      clay *= 1.0 - 0.30 * smoothstep(0.70, 0.86, noise(q * 27.0));
      let mortar = vec3f(0.60, 0.56, 0.50) * (0.74 + 0.40 * noise(q * 38.0));
      return mix(mix(clay * 0.62, mortar, b.z), clay, smoothstep(0.0, 0.012, b.x));
    }
    case 8u: { // one body stands for a pinch of sand: many grains, light and dark
      let grain_ = hash(floor(p * 95.0) + seed * 211.0);
      return tint * (0.95 + 0.12 * hash(vec2f(seed, 7.0))) * (1.0 + (0.62 * grain_ - 0.31 - 0.25 * step(0.94, grain_)) * fine(48.0));
    }
    case 12u: { // ice: clear at the edge, milky inside, with cracks and small bubbles
      let milk = smoothstep(0.35, 0.75, fbm(q * 2.6)); let crack = pow(1.0 - abs(2.0 * noise(q * vec2f(3.1, 4.3) + 1.7 * noise(q * 2.0)) - 1.0), 22.0) + 0.6 * pow(1.0 - abs(2.0 * noise(q * 7.0 + 9.0) - 1.0), 26.0);
      let cell = floor(q * 26.0); let air_ = smoothstep(0.30, 0.16, length(fract(q * 26.0) - 0.5)) * step(0.90, hash(cell)) * fine(26.0);
      return mix(tint * vec3f(0.80, 0.92, 1.0), vec3f(0.93, 0.98, 1.0), 0.55 * milk) + 0.32 * crack + 0.25 * air_;
    }
    case 14u: { // keg: red staves, dark hoops, and a pale sign with a flame
      let t = p.y / look.z; let u = p.x / (look.y * (1.0 - 0.18 * t * t)); let turn = asin(clamp(u, -1.0, 1.0)) * 2.6; let stave = floor(turn + 0.5); let joint = smoothstep(0.05, 0.0, abs(fract(turn) - 0.5) * 0.55);
      var c = vec3f(0.66, 0.13, 0.09) * (0.86 + 0.20 * hash(vec2f(stave, seed)) + 0.24 * (noise(q * vec2f(60.0, 5.0)) - 0.5) * fine(60.0)) * (1.0 - 0.5 * joint);
      let hoop = min(abs(abs(t) - 0.52), abs(abs(t) - 0.95)) * look.z; c = mix(c, vec3f(0.20, 0.21, 0.24) * (1.25 - 0.4 * abs(u)), smoothstep(0.030, 0.022, hoop));
      let s = p / min(look.y, 0.75 * look.z); let sign_ = abs(s.x) + abs(s.y) - 0.56; let f = s * vec2f(1.0, 1.0) - vec2f(0.0, 0.10); let flame = length(vec2f(f.x * (1.0 + 1.4 * max(-f.y * 3.2, 0.0)), max(f.y, 0.45 * f.y))) - 0.15;
      c = mix(c, vec3f(0.95, 0.80, 0.42), smoothstep(0.02, -0.02, sign_)); return mix(c, vec3f(0.10, 0.07, 0.06), smoothstep(0.02, -0.02, min(flame, abs(sign_ + 0.07) - 0.018))) * (1.0 - 0.30 * u * u);
    }
    case 15u: { return tint * (0.72 + 0.42 * smoothstep(-0.3, 0.7, sin((p.x + 1.1 * p.y) * 190.0)) * fine(30.0)); } // cord: twisted strands
    case 13u: { return tint * (0.95 + 0.14 * fbm(q * 2.5)); } // wax: even, soft
    case 16u: { return select(tint, tint * (0.72 + 0.40 * smoothstep(-0.5, 0.5, sin(p.x * 80.0)) * fine(13.0) + 0.14 * step(0.0, sin(p.x * 13.0))), look.x == 0.0); } // cloth seen from its edge
    case 20u: { let a = noise(q * 15.0); let b = noise(q * 34.0 + 5.0); return tint * (1.06 - 0.42 * smoothstep(0.64, 0.80, a) * fine(15.0) - 0.26 * smoothstep(0.62, 0.80, b) * fine(34.0)) * (0.93 + 0.14 * fbm(q * 3.0)); } // sponge: large holes and small ones
    case 19u: { let a = noise(q * 24.0); let b = noise(q * 41.0 + 9.0); return tint * (1.02 - (0.42 * smoothstep(0.66, 0.80, a) + 0.30 * smoothstep(0.68, 0.80, b)) * fine(24.0)) * (0.95 + 0.10 * fbm(q * 3.0)); } // foam: pores of two sizes
    default: { return tint; }
  }
}
// How low a place of a thirsty material lies, 0 to 1: the hollows drink first.
fn hollow(kind: u32, p: vec2f, look: vec4f, seed: f32) -> f32 {
  let q = p + seed * 37.0;
  switch kind {
    case 1u: { return smoothstep(0.3, 0.7, noise((alongGrain(p, look) + seed * 37.0) * vec2f(5.0, 60.0))); }
    case 6u: { return 1.0 - smoothstep(0.3, 0.7, fbm(q * 7.0)); }
    case 7u: { return max(1.0 - smoothstep(0.0, 0.022, bricks(p, look, seed).x), 1.0 - smoothstep(0.3, 0.7, fbm(q * 17.0))); }
    case 20u: { return max(smoothstep(0.45, 0.75, noise(q * 15.0)), smoothstep(0.45, 0.75, noise(q * 34.0 + 5.0))); }
    default: { return 0.5; }
  }
}
// Strength and sharpness of the reflection of the workshop light.
fn gloss(kind: u32) -> vec2f {
  switch kind { case 0u: { return vec2f(0.34, 26.0); } case 1u: { return vec2f(0.07, 14.0); } case 2u: { return vec2f(0.42, 48.0); } case 3u: { return vec2f(0.80, 60.0); } case 4u: { return vec2f(0.55, 70.0); } case 5u: { return vec2f(0.10, 12.0); } case 12u: { return vec2f(0.75, 46.0); } case 13u: { return vec2f(0.22, 16.0); } case 18u: { return vec2f(0.85, 34.0); } default: { return vec2f(0.02, 8.0); } }
}
// What the drops here stop of the light: little for water, as much as a jelly for syrup and wax.
fn soaks(uv: vec2f) -> f32 { let w = textureSampleLevel(field, smooth_, uv, 0.0); return smoothstep(SURFACE - 0.06, SURFACE + 0.06, w.r) * mix(mix(0.044, 0.008, view.water.y), 0.16, w.a / max(w.r, 1e-3)); }
struct Two { @location(0) scene: vec4f, @location(1) medium: vec4f }
struct Three { @location(0) scene: vec4f, @location(1) medium: vec4f, @location(2) solid: vec4f }
// Half of a lightning sign; the other half is the same one turned round.
fn spark(p: vec2f) -> f32 { return max(p.y - 0.15, max(-0.854 * (p.x - 0.25) - 0.52 * (p.y + 1.0), 0.99 * (p.x - 0.25) + 0.13 * (p.y + 1.0))); }
@fragment fn fsBody(b: Body) -> Three {
  let c = cards[b.i]; let pixel = view.map.w / view.room.y; var far = distanceTo(b.at, c.look);
  let bends = c.tint.w == 18.0 || c.tint.w == 19.0;
  if (bends && c.look.x == 0.0) { let r = min(0.09, 0.6 * min(c.look.y, c.look.z)); let q = abs(b.at) - c.look.yz + r; far.x = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r; } // no sharp corner
  // A jelly that has set in a mould: form.js gives how deep each place is.
  if (c.tint.w == 18.0 && c.eaten.x > 0.0) { far.x = ${FIELD.OUT} - ${FIELD.DEEP} * textureSampleLevel(cells, smooth_, clamp((b.at - c.grid.xy) / c.grid.zw, vec2f(0.5), c.eaten.yz - 0.5) / ${GRID}.0, i32(c.eaten.x) - 1, 0.0).r; }
  // A pinch of sand is a sprinkle of small grains: packed in its middle, a few alone around it. Side by side, pinches fill each other.
  if (u32(c.tint.w) == 8u) {
    let place = b.at * 58.0; let id = floor(place); let own = hash(id + fract(c.state.z) * 97.0); let out = length((id + 0.5) / 58.0) / c.look.y;
    far.x = max((length(fract(place) - 0.5 - 0.3 * (vec2f(own, fract(own * 17.0)) - 0.5)) - 0.5) / 58.0, 0.03 * (own - 1.0 + smoothstep(0.95, 1.75, out)));
    if (out < 1.05) { far.x = -0.02; }
  }
  // Where a shock has cut the body: a clean line in glass, a rough one in clay and stone, splinters in wood. Two neighbours keep the same line.
  for (var k = 0u; k < u32(c.eaten.w); k++) {
    let pair = cards[b.i].cut[k / 2u]; let line = select(pair.xy, pair.zw, (k & 1u) == 1u); let n = vec2f(cos(line.x), sin(line.x)); let way = select(-1.0, 1.0, n.x + 0.001 * n.y > 0.0);
    var rough = 0.0; let m = u32(c.tint.w);
    if (m == 4u || m == 6u || m == 7u) { rough = 0.022 * (fbm(b.at * 14.0) - 0.5); }
    if (m == 1u) { let g = alongGrain(b.at, c.look); let across = abs(select(n.x, n.y, c.look.x < 0.5 && c.look.z > c.look.y)); rough = (0.10 * across + 0.006) * (noise(vec2f(g.x * 3.0, g.y * 55.0)) - 0.5); }
    let side = dot(b.at, n) - line.y + way * rough; let near = select(0.0, max(0.07 - abs(far.x - side), 0.0), bends); // the corners of a soft piece are round
    far.x = max(far.x, side) + near * near / 0.28;
  }
  // Where fire has eaten the body, a rough edge takes the place of its outline.
  var ate = vec4f(1.0, 0.0, 0.0, 0.0); let eaten = c.eaten.x > 0.0 && c.tint.w != 18.0;
  if (eaten) {
    let rough = 0.35 * c.grid.zw * (vec2f(noise(b.at * 31.0), noise(b.at * 31.0 + 40.0)) + 0.6 * vec2f(noise(b.at * 73.0), noise(b.at * 73.0 + 40.0)) - 0.8);
    ate = textureSampleLevel(cells, smooth_, clamp((b.at + rough - c.grid.xy) / c.grid.zw, vec2f(0.5), c.eaten.yz - 0.5) / ${GRID}.0, i32(c.eaten.x) - 1, 0.0);
    // What melts keeps a smooth edge.
    if (c.tint.w >= 12.0) { ate = textureSampleLevel(cells, smooth_, clamp((b.at - c.grid.xy) / c.grid.zw, vec2f(0.5), c.eaten.yz - 0.5) / ${GRID}.0, i32(c.eaten.x) - 1, 0.0); }
    far.x = max(far.x, (select(0.16 + 0.22 * noise(b.at * 47.0), 0.42, c.tint.w >= 12.0) - ate.r) * 1.3 * min(c.grid.z, c.grid.w));
  }
  if (c.tint.w == 18.0) { far.x = max(far.x, 0.22 * (b.burnt.x - 0.42)); } // melted jelly
  let scorch = b.burnt.x > 0.0 && c.tint.w != 18.0; let gone = b.burnt.x - 0.70 - 0.26 * noise(b.at * 27.0 + 11.0); if (scorch) { far.x = max(far.x, 0.14 * gone); }
  let d = far.x;
  let slope = vec2f(dpdx(d), dpdy(d)) / pixel; // towards the outside, in the scene
  let mark = u32(c.state.w) & 3u; let burns = c.state.w >= 4.0; let char_ = fract(c.state.w); let outline = select(0.0, 0.035, mark == 1u);
  if (d > pixel + outline) {
    if (c.look.x == 29.0 && behind(b.at, c.look.yz)) { return Three(vec4f(mix(c.tint.rgb, vec3f(1.0), 0.3), 0.13), vec4f(0.0, 0.0, 0.0, soaks(b.pos.xy / view.room.xy)), vec4f(0.0)); }
    discard;
  }
  let cover = clamp(0.5 - d / pixel, 0.0, 1.0);
  let kind = u32(c.tint.w); let glow = c.state.x; let wet = select(c.state.y, 0.0, burns); let fed = select(0.0, c.state.y, burns); let seed = fract(c.state.z);
  let turned = vec2f(b.at.x * c.place.z - b.at.y * c.place.w, b.at.x * c.place.w + b.at.y * c.place.z);
  var color = mix(c.tint.rgb, matter(kind, b.at, c.place.xy + turned, c.look, c.tint.rgb, seed), view.light.w);
  // Water darkens what drinks it.
  let damp = select(select(wet, 1.0 - exp(-6.0 * wet), kind == 8u), 0.0, c.look.x == 11.0 || c.look.x >= 13.0); if (damp > 0.0) { color = mix(color, color * color * 0.70, 0.75 * clamp(damp + select(1.4, 4.0, kind == 20u) * damp * (1.0 - damp) * (hollow(kind, b.at, c.look, seed) - 0.5), 0.0, 1.0)); }
  // The workshop light comes from the top left: it catches rounded edges, grain and joints.
  let e = max(pixel, 0.004); let h = height(kind, b.at, c.look, seed);
  let dh = vec2f(height(kind, b.at + vec2f(e, 0.0), c.look, seed) - h, height(kind, b.at + vec2f(0.0, e), c.look, seed) - h) / e * view.light.w;
  let round_ = select(clamp(1.0 + d / select(select(0.045, 0.026, kind == 6u || kind == 7u), 0.13, bends), 0.0, 1.0), 0.0, kind == 8u);
  let n = normalize(vec3f((slope * round_ * round_ * 1.1 - vec2f(dh.x * c.place.z - dh.y * c.place.w, dh.x * c.place.w + dh.y * c.place.z)) * view.water.x, 1.0));
  let sun = vec3f(-0.38, -0.62, 0.686); let g = mix(gloss(kind), vec2f(0.34, 30.0), smoothstep(0.3, 1.0, damp)); // a film of water shines wide and soft
  let hit = g.x * pow(max(dot(n, normalize(sun + vec3f(0.0, 0.0, 1.0))), 0.0), g.y) * min(view.water.x, 1.0);
  color = color * clamp(dot(n, sun) / sun.z, 0.30, 1.75) + hit;
  // Fire eats the surface from place to place: black first, with red cracks as long as it burns.
  var ember = 0.0;
  if ((char_ > 0.0 || eaten) && kind < 12u) {
    let bite = fbm(b.at * 9.0 + seed * 31.0); let black = select(smoothstep(bite - 0.12, bite + 0.12, 1.5 * char_ + 0.10 * smoothstep(-0.10, 0.0, d)), smoothstep(bite - 0.25, bite + 0.10, 1.15 * ate.g), eaten);
    color = mix(color, vec3f(0.055, 0.05, 0.05) * (0.7 + 0.9 * bite) + 0.4 * hit, black);
    if (burns) { let crack = pow(1.0 - abs(2.0 * fbm(b.at * 11.0 + seed * 11.0) - 0.92), 14.0) * smoothstep(0.35, 0.75, noise(b.at * 5.0 + seed * 23.0)); ember = black * select(1.0, ate.b, eaten) * (crack + 0.5 * smoothstep(-0.05, 0.0, d)) * (0.55 + 0.45 * noise(b.at * 4.0 + vec2f(view.room.w * mix(1.7, 5.0, step(0.3, fed)), 0.0))) * (1.0 + 1.8 * fed); }
  }
  if (scorch) { // cloth and foam: brown, then black, with a red rim where the fire eats
    let bite = fbm(b.at * 9.0 + seed * 31.0); let burnt = b.burnt.x + 0.30 * (bite - 0.5) * smoothstep(0.0, 0.1, b.burnt.x);
    color = mix(color, color * vec3f(0.55, 0.38, 0.26), smoothstep(0.02, 0.22, burnt)); color = mix(color, vec3f(0.05, 0.045, 0.045) * (0.6 + 0.9 * bite), smoothstep(0.14, 0.42, burnt));
    ember = b.burnt.y * smoothstep(0.25, 0.60, burnt) * (0.9 * smoothstep(-0.30, -0.02, gone) + 0.25) * (0.45 + 0.55 * noise(b.at * 13.0 + vec2f(view.room.w * 2.1, 0.0)));
  }
  // Light is worked out in the flat plane, where a rope or a thin plank would stop it like a wall. In a real room it passes in front and behind: thin pieces stop little of it.
  let girth = select(select(1.0, c.look.y, c.look.x == 15.0), min(c.look.y, c.look.z), c.look.x == 0.0 || c.look.x == 7.0);
  var alpha = cover; var dim = max(6.0 * pow(view.light.y, 2.5), 0.02); dim = mix(min(dim, THIN), dim, smoothstep(0.075, 0.25, girth)); var emit = c.tint.rgb * glow * view.light.x;
  if (kind == 3u && glow <= 0.0) { // glass: a clear body with a bright edge, and one reflection that follows its outline on the side of the lamp
    let thick = select(girth, 0.5 * (c.look.y - c.look.z), c.look.x == 4.0);
    let facing = dot(slope / max(length(slope), 1e-3), vec2f(-0.52, -0.85)); let edge = smoothstep(min(0.045, 0.7 * thick), 0.0, -d) * select(1.0, 0.6 * smoothstep(0.018, 0.0, -d) + 0.2, c.eaten.w > 0.0);
    let long = select(0.0, abs(dot(turned, vec2f(-slope.y, slope.x))) / max(c.look.y, c.look.z), c.look.x == 0.0); let shine = 0.80 * view.light.w * smoothstep(min(0.034, 0.25 * thick), 0.0, abs(d + min(0.10, 0.5 * thick))) * smoothstep(0.35, 0.95, facing) * smoothstep(1.0, 0.45, long);
    // Just inside the bright line, a dark one: it shows the edge before a pale wall.
    let dark = smoothstep(0.006, 0.016, -d) * edge * (0.70 - 0.35 * facing);
    color = mix(mix(c.tint.rgb * 0.75, vec3f(0.95, 1.0, 1.05), shine), mix(vec3f(0.92, 0.98, 1.0), c.tint.rgb * 0.22, dark), edge) + hit; alpha *= mix(0.30 + 0.6 * shine, 0.95, edge); dim = 0.12;
  }
  // Ice lets some of the room through, and shines at its edge. Wax lets a little light in.
  if (kind == 12u) { let edge = smoothstep(0.09, 0.0, -d); color += 0.10 * edge; alpha *= mix(0.74, 0.92, edge); dim = 0.10; }
  if (kind == 18u) { // jelly: the light goes in at the top left and comes out opposite, with a wet skin
    let edge = smoothstep(0.10, 0.0, -d); let deep = clamp(0.5 + 0.55 * dot(turned, vec2f(0.5, 0.75)) / max(c.look.y, 0.2), 0.0, 1.0); let q = b.at * 13.0; let bubble = smoothstep(0.10, 0.05, abs(length(fract(q) - 0.5 - 0.2 * (vec2f(hash(floor(q)), hash(floor(q) + 7.0)) - 0.5)) - 0.12 * hash(floor(q) + 3.0))) * step(0.90, hash(floor(q) + 11.0)) * fine(26.0) * view.light.w;
    color = c.tint.rgb * (0.50 + 0.75 * deep + 0.30 * edge) * clamp(dot(n, sun) / sun.z, 0.55, 1.45) + 0.16 * bubble + vec3f(0.10) * edge + 1.1 * hit; color = mix(color, c.tint.rgb * (1.05 + 0.25 * edge), char_); alpha *= mix(0.80, 0.94, edge * (1.0 - char_)); dim = 0.16; emit = c.tint.rgb * (glow * view.light.x);
  }
  if (kind == 16u && c.look.x == 0.0) { dim = 0.45; } // light goes through cloth
  if (kind == 13u) { color *= 1.0 + 0.16 * smoothstep(0.12, 0.0, -d); }
  if (c.look.x == 14.0) { // cold plate: ribs, a blue line when it runs, and frost on its skin
    let rib = smoothstep(0.30, 0.42, abs(fract(b.at.x / 0.11) - 0.5)); color = mix(color * (0.80 + 0.25 * rib), vec3f(0.25, 0.62, 1.0) * (0.35 + 0.95 * wet), smoothstep(0.022, 0.014, abs(b.at.y)) * step(abs(b.at.x), c.look.y - 0.08)); emit = vec3f(0.10, 0.32, 0.60) * 0.30 * wet * smoothstep(0.022, 0.014, abs(b.at.y)) * view.light.x;
    color = mix(color, vec3f(0.90, 0.96, 1.0), wet * smoothstep(0.05, 0.0, -d) * smoothstep(0.30, 0.62, noise(b.at * 34.0) + 0.3 * noise(b.at * 80.0)));
  }
  if (c.look.x == 18.0) { // the dial: wet says how far the needle turns
    let q = b.at - vec2f(0.66 * c.look.y, -c.look.z - 0.20); let r = length(q);
    if (r < 0.16) {
      let turn = atan2(q.x, -q.y); let a = -2.2 + 4.4 * wet; let way = vec2f(sin(a), -cos(a)); let along = dot(q, way); let needle = max(abs(dot(q, vec2f(way.y, -way.x))) - 0.009, max(-along - 0.03, along - 0.10));
      var face = vec3f(0.93, 0.92, 0.86); face = mix(face, vec3f(0.86, 0.14, 0.10), step(1.1, turn) * step(turn, 2.2) * smoothstep(0.004, 0.0, abs(r - 0.105) - 0.012));
      let tick_ = abs(fract((turn + 2.2) / 0.55 + 0.5) - 0.5) * 0.55 * r; face = mix(face, vec3f(0.12), step(abs(turn), 2.25) * smoothstep(0.008, 0.004, tick_) * step(0.088, r) * step(r, 0.12));
      face = mix(face, vec3f(0.75, 0.10, 0.06), smoothstep(0.004, -0.002, min(needle, r - 0.018))); color = mix(face, vec3f(0.78, 0.60, 0.26) * (0.7 + 0.5 * n.x + 0.3), smoothstep(0.126, 0.132, r));
    }
  }
  if (c.look.x >= 21.0) { // electric things and magnets
    let q = b.at; let L = c.look; let round = clamp(dot(n, sun) / sun.z, 0.35, 1.5); let brass = vec3f(0.86, 0.62, 0.28);
    if (L.x == 21.0) { // black can, copper head on the side of the button, and a plus
      let v = q.y / L.z; let curve = (1.0 - 0.55 * v * v) * (1.0 + 0.45 * smoothstep(0.25, 0.0, abs(v + 0.45))); let head = smoothstep(-0.004, 0.004, q.x - 0.36 * L.y);
      color = mix(vec3f(0.10, 0.11, 0.13), vec3f(0.84, 0.50, 0.20), head) * curve * 1.05; color = select(color, vec3f(0.80, 0.82, 0.86) * curve, q.x > L.y - 0.01);
      let s = 0.10 * min(1.0, L.z / 0.2); let a = abs(q - vec2f(0.68 * L.y, 0.0)); let e = abs(q - vec2f(-0.62 * L.y, 0.0)); let plus = min(max(a.x - s, a.y - 0.22 * s), max(a.y - s, a.x - 0.22 * s)); let minus = max(e.x - s, e.y - 0.22 * s);
      color = mix(color, vec3f(0.98, 0.96, 0.90), smoothstep(0.004, -0.004, min(plus, minus))); let p = (q + vec2f(0.12 * L.y, 0.0)) / (0.66 * L.z); color = mix(color, vec3f(0.98, 0.80, 0.22), smoothstep(0.03, -0.03, min(spark(p), spark(-p))));
    }
    if (L.x == 22.0) {
      let y = q.y / L.y; if (y < 0.80) { // glass, and the thread inside
        let s = min(dot(q, q) / (L.y * L.y), 1.0); let wave = abs(q.y + 0.10 * L.y - 0.10 * L.y * sin(q.x / L.y * 22.0)) - 0.022 * L.y; let thread = min(max(wave, abs(q.x) - 0.36 * L.y), max(abs(abs(q.x) - 0.36 * L.y + 0.16 * max(q.y, 0.0)) - 0.018 * L.y, -q.y - 0.10 * L.y));
        let hot = min(glow, 7.0) / 5.0; color = mix(vec3f(0.62, 0.70, 0.76) * (0.45 + 0.65 * s), c.tint.rgb * (1.0 + 0.5 * (1.0 - s)), min(1.0, 1.2 * hot)); color = mix(color, mix(vec3f(0.24, 0.20, 0.18), vec3f(1.7, 1.5, 1.1), min(1.0, 2.0 * hot)), smoothstep(0.006, -0.002, thread)) + hit + 0.35 * smoothstep(0.16, 0.0, length(q / L.y - vec2f(-0.42, -0.46)));
        emit *= 0.22 * hot; alpha *= mix(0.42 + 0.55 * min(1.0, 1.5 * hot), 0.95, smoothstep(0.72, 1.0, s)); dim = 0.10;
      } else { color = brass * (0.55 + 0.35 * sin(y * 28.0)) * (1.25 - 1.1 * abs(q.x) / L.y); emit = vec3f(0.0); if (y > 1.52) { color = vec3f(0.16, 0.16, 0.18); } }
    }
    if (L.x == 23.0) { // motor: ribs around, copper windings behind three windows, and its shaft
      let r = length(q) / L.y; let turn = atan2(q.y, q.x); let rib = 0.80 + 0.20 * smoothstep(0.2, 0.5, abs(fract(turn * 5.093) - 0.5)); color = vec3f(0.26, 0.38, 0.50) * mix(1.0, rib, step(0.80, r)) * round;
      let window = max(max(abs(r - 0.56) - 0.15, 0.0), 1.2 * (abs(fract(turn * 0.4775 + 0.25) - 0.5) - 0.30)); let coil_ = vec3f(0.82, 0.42, 0.16) * (0.60 + 0.45 * sin(r * 95.0)); color = mix(color, coil_, smoothstep(0.02, 0.0, window)); color = mix(color, vec3f(0.80, 0.82, 0.86) * (0.7 + 0.3 * n.x), smoothstep(0.24, 0.22, r));
    }
    if (L.x == 24.0) { // switch: a blade that lies on two clips when it is shut
      color = vec3f(0.30, 0.31, 0.35) * round; let from_ = vec2f(-0.52 * L.y, 0.0); let a = mix(-0.62, 0.0, wet); let way = vec2f(cos(a), sin(a)); let e = q - from_; let along = clamp(dot(e, way), 0.0, 1.06 * L.y); let blade = length(e - way * along) - 0.20 * L.z;
      let clips = min(length(q - from_), length(q - vec2f(0.52 * L.y, 0.0))) - 0.34 * L.z; color = mix(color, brass * 0.9, smoothstep(0.004, -0.004, clips)); color = mix(color, select(vec3f(0.94, 0.30, 0.20), vec3f(0.36, 0.86, 0.46), wet > 0.5), smoothstep(0.004, -0.004, blade));
    }
    if (L.x == 25.0) { // coil: copper around an iron core
      let v = q.x / L.y; let core = step(0.80 * L.z, abs(q.y)); let row = fract(q.y / 0.045 + 0.10 * v); color = mix(vec3f(0.86, 0.44, 0.17) * (0.55 + 0.75 * sin(row * 3.1416)), vec3f(0.46, 0.49, 0.54), core) * (1.12 - 0.62 * v * v);
      color = mix(color, vec3f(1.0, 0.72, 0.40), 0.22 * wet * (1.0 - core));
    }
    if (L.x == 26.0) { // magnet: red and blue, with bare ends
      let tip = smoothstep(-0.004, 0.004, abs(q.x) - L.y + 0.11); color = mix(select(vec3f(0.16, 0.34, 0.80), vec3f(0.84, 0.13, 0.12), q.x > 0.0), vec3f(0.74, 0.77, 0.82), tip) * round * (1.0 - 0.10 * fbm(q * 9.0)) + 0.5 * hit;
      let s = (abs(q.x) - 0.52 * L.y) / (0.55 * L.z) * sign(q.x); let t = q.y / (0.55 * L.z); let N = max(max(abs(s) - 0.55, abs(t) - 0.75), -max(0.22 - min(abs(s - 0.42), min(abs(s + 0.42), abs(s - 0.62 * t) * 0.8)), -9.0)); let S = max(max(abs(s) - 0.5, abs(t) - 0.75), min(min(abs(t), abs(abs(t) - 0.62)) - 0.13, max(abs(s + 0.38 * sign(-t)) - 0.13, abs(abs(t) - 0.31) - 0.31)));
      let sign_ = select(S, max(max(abs(s) - 0.55, abs(t) - 0.75), min(abs(abs(s) - 0.42) - 0.13, abs(s - 0.56 * t) - 0.15)), q.x > 0.0); color = mix(color, vec3f(0.97), smoothstep(0.08, -0.02, sign_));
    }
    if (L.x == 28.0) { // bright bevel on the left, dark one on the right, and a wooden handle
      let grip = smoothstep(-0.004, 0.004, q.y - 0.5 * L.z); let steel_ = select(vec3f(0.42, 0.46, 0.52), vec3f(0.86, 0.90, 0.95), q.x < 0.0) * (0.80 + 0.25 * smoothstep(0.02, 0.0, abs(q.x))) + 0.6 * hit;
      let rivet = smoothstep(0.018, 0.012, min(length(q - vec2f(0.0, 0.64 * L.z)), length(q - vec2f(0.0, 0.86 * L.z)))); color = mix(steel_, mix(vec3f(0.40, 0.22, 0.11) * round * (0.85 + 0.3 * noise(vec2f(q.x * 60.0, q.y * 7.0))), vec3f(0.85, 0.72, 0.42), rivet), grip);
    }
    if (L.x == 27.0) { color = c.tint.rgb * (1.20 - 0.8 * abs(q.y) / L.z) + 0.25 * smoothstep(0.35, 0.0, abs(q.y / L.z + 0.4)); dim = min(dim, THIN); }
  }
  if (c.look.x == 19.0) { // balloon: thin rubber that the light goes through, with a window of light on its shoulder
    let q = vec2f(b.at.x, select(b.at.y, b.at.y / ${LONG}, b.at.y > 0.0)) / c.look.y; let s = min(dot(q, q), 0.985); let m = normalize(vec3f(vec2f(q.x * c.place.z - q.y * c.place.w, q.x * c.place.w + q.y * c.place.z), sqrt(1.0 - s)));
    let shine = pow(max(dot(m, normalize(sun + vec3f(0.0, 0.0, 1.0))), 0.0), 70.0) + 0.16 * smoothstep(0.80, 0.98, dot(m, normalize(vec3f(0.62, 0.55, 0.55))));
    let through = 0.30 * smoothstep(0.35, 1.0, s) * max(m.y, 0.0); let skin = c.tint.rgb * (0.50 + 0.62 * max(dot(m, sun), 0.0) + through);
    color = select(skin + 0.75 * shine * min(view.water.x, 1.0), c.tint.rgb * 0.55, b.at.y > ${LONG} * c.look.y); alpha *= mix(0.86, 0.97, s); dim = 0.35;
  }
  if (c.look.x == 20.0) { // hot-air balloon: gores sewn side by side, warm from inside when the burner is on
    let a = c.look.y; let y = b.at.y / a;
    if (y < 1.35) {
      let half_ = select((1.0 - 0.541 * y) / 0.841, sqrt(max(1.0 - y * y, 0.0004)), y < 0.541); let u = clamp(b.at.x / a / half_, -1.0, 1.0); let turn = asin(u) * 2.5465 + 4.0; let gore = floor(turn); let seam = smoothstep(0.10, 0.0, min(fract(turn), 1.0 - fract(turn)) * sqrt(1.0 - 0.95 * u * u));
      let m = normalize(vec3f(u * half_ * c.place.z - 0.8 * min(y, 0.7) * c.place.w, u * half_ * c.place.w + 0.8 * min(y, 0.7) * c.place.z, sqrt(max(1.0 - u * u, 0.02))));
      var dye = select(c.tint.rgb, vec3f(0.95, 0.91, 0.82), (i32(gore) & 1) == 1); dye = mix(dye, c.tint.rgb * 0.62, max(smoothstep(0.045, 0.035, abs(y - 0.62)), smoothstep(1.24, 1.26, y)));
      let puffed = 0.90 + 0.12 * sin(fract(turn) * 3.1416); color = dye * (0.46 + 0.66 * max(dot(m, sun), 0.0)) * puffed * (1.0 - 0.30 * seam);
      let lamp_ = wet * exp(-1.9 * max(1.45 - y, 0.0)) * (0.92 + 0.08 * noise(vec2f(view.room.w * 7.0, seed * 9.0))); color += dye * vec3f(1.0, 0.62, 0.28) * 1.15 * lamp_; emit = dye * vec3f(1.0, 0.55, 0.20) * 0.16 * lamp_ * view.light.x; dim = 0.10;
    } else if (y > ${(BASKET.y - BASKET.h).toFixed(3)} && abs(b.at.x) > 0.0) { // wicker
      let g = vec2f(b.at.x, b.at.y) * vec2f(26.0, 34.0); let weave = 0.5 + 0.5 * sin(g.x * 3.1416 + 3.1416 * floor(g.y)) * sin(fract(g.y) * 3.1416); color = vec3f(0.60, 0.40, 0.20) * (0.55 + 0.60 * weave) * clamp(dot(n, sun) / sun.z, 0.4, 1.5);
      color = mix(color, vec3f(0.34, 0.20, 0.10), smoothstep(0.045, 0.035, b.at.y - ${(BASKET.y - BASKET.h).toFixed(3)} * a));
    } else { color = select(vec3f(0.30, 0.24, 0.18), vec3f(0.42, 0.45, 0.50) * (0.8 + 0.4 * n.x), abs(b.at.y - 1.72 * a) < 0.036 * a && abs(b.at.x) < 0.125 * a); dim = 0.6; }
  }
  // The light of the fire goes out between the feet of the burner.
  if (c.look.x == 9.0 && b.at.y < c.look.z - 2.0 * c.look.w) { dim *= 0.04; }
  if (c.look.x == 10.0) { color = mix(color, vec3f(0.62, 0.50, 0.30) * (0.7 + 0.6 * n.x), smoothstep(-0.05, -0.04, abs(b.at.y) - c.look.y)); alpha = max(alpha, cover * step(c.look.y - 0.045, abs(b.at.y))); }
  if (c.look.x == 12.0) { // mirror: silver between two dark ends, with reflections that stay in place while it moves
    let sky = 0.5 + 0.5 * sin((c.place.x + turned.x) * 5.0 - (c.place.y + turned.y) * 7.0); color = mix(vec3f(0.66, 0.76, 0.84), vec3f(0.97, 0.99, 1.0), sky) * (0.75 + 0.25 * clamp(dot(n, sun) / sun.z, 0.3, 1.5));
    color = mix(color, vec3f(0.13, 0.14, 0.17), smoothstep(-0.07, -0.06, abs(b.at.x) - c.look.y));
  }
  if (c.look.x == 13.0 && b.at.x > -0.08 * c.look.y) { // blades seen from the side, behind the wires of the cage; wet says that they turn
    let h = b.at.y / c.look.z; let t = view.room.w * 23.0 * wet; var blade = 0.0; var lightness = 0.0;
    for (var k = 0; k < 3; k++) { let a = t + 0.6 + f32(k) * TAU / 3.0; let tip = sin(a) * 0.88; let on = step(0.0, h * tip) * step(abs(h), abs(tip)); if (on > 0.0) { blade = 1.0; lightness = max(lightness, 0.45 + 0.55 * abs(cos(a))); } }
    // Turning fast, the blades melt into a pale disc.
    blade = mix(blade, 0.85, 0.75 * wet) * step(abs(h), 0.88); lightness = mix(lightness, 0.80 + 0.15 * sin(h * 9.0 + t * 0.13), 0.75 * wet);
    let hub = 1.0 - smoothstep(0.13, 0.15, abs(h));
    let wire = max(smoothstep(0.30, 0.12, abs(fract(b.at.y / 0.095) - 0.5)) * 0.8, smoothstep(0.86, 0.90, abs(h)));
    color = mix(vec3f(0.08, 0.09, 0.11), vec3f(0.36, 0.74, 0.84) * lightness, blade); color = mix(color, vec3f(0.92, 0.55, 0.20), hub);
    color = mix(color, vec3f(0.80, 0.83, 0.87) * (0.75 + 0.25 * n.x), wire) + 0.5 * hit; alpha *= mix(0.80, 1.0, max(wire, max(hub, blade * 0.8))); dim = 0.4;
  }
  // For a projector, wet says that it shines: see frame().
  if (c.look.x == 11.0 && b.at.x > 0.84 * c.look.y && abs(b.at.y) < 0.88 * c.look.z) { color = mix(vec3f(0.30, 0.32, 0.36), vec3f(1.0, 0.98, 0.90), wet); emit = vec3f(1.0, 0.95, 0.86) * 1.6 * wet * view.light.x; }
  if (far.y < 0.0 && glow <= 0.0) { let deep = smoothstep(0.0, 0.05, -far.y); color *= mix(1.0, 0.16, deep); dim = mix(dim, 0.5, deep); }
  if (glow > 0.0 && c.look.x != 22.0) { color = mix(c.tint.rgb, vec3f(1.0), 0.45 + 0.35 * smoothstep(0.0, 0.14, -d)); emit *= select(1.0, 0.45, far.y < 0.0); }
  color += vec3f(1.5, 0.42, 0.06) * ember; emit += vec3f(0.55, 0.14, 0.02) * ember * view.light.x;
  if (mark == 2u) { return Three(vec4f(mix(color, vec3f(1.0), 0.15), 0.5 * alpha), vec4f(0.0), vec4f(0.0)); }
  if (outline > 0.0) { let line = clamp((outline - d) / pixel, 0.0, 1.0); color = mix(vec3f(1.0, 0.95, 0.66), color, cover); alpha = max(alpha, line); }
  return Three(vec4f(color, alpha), vec4f(emit, dim) * cover, vec4f(vec3f(select(1.0, 0.45, burns)), max(cover, step(0.001, outline) * alpha)));
}

// ---- Embers: small broken squares, white hot, then red, then ash. Grains of powder: the same, dark.
struct Grain { @builtin(position) pos: vec4f, @location(0) at: vec2f, @location(1) @interpolate(flat) look: vec4f }
@vertex fn vsGrain(@builtin(vertex_index) n: u32, @builtin(instance_index) i: u32) -> Grain {
  let g = grains[i]; let seed = fract(g.w); let c = corner(n) * 1.25; let a = seed * 40.0 + g.x * 2.0; let turn = vec2f(cos(a), sin(a));
  return Grain(screen(g.xy + g.z * vec2f(c.x * turn.x - c.y * turn.y, c.x * turn.y + c.y * turn.x)), c, vec4f(floor(g.w) % 256.0 / 255.0, seed, g.z, step(256.0, g.w)));
}
@fragment fn fsGrain(g: Grain) -> Three {
  let seed = g.look.y; let pixel = view.map.w / view.room.y / g.look.z; let q = abs(g.at) - vec2f(0.92, 0.72 + 0.25 * fract(seed * 7.0)) + 0.35;
  let d = length(max(q, vec2f(0.0))) - 0.35 + 0.16 * (noise(g.at * 2.3 + seed * 50.0) - 0.5); if (d > pixel) { discard; }
  // Each one has its own heat, and breathes.
  let heat = g.look.x * (0.42 + 0.78 * fract(seed * 13.7)) * (0.86 + 0.28 * noise(vec2f(seed * 90.0, view.room.w * 2.2))); let rim = smoothstep(-0.55, 0.0, d);
  var ash = mix(vec3f(0.11, 0.085, 0.07), vec3f(0.40, 0.37, 0.35), pow(fract(seed * 5.3), 3.0)) * (1.0 - 0.45 * rim) * (1.0 + 0.5 * dot(g.at, vec2f(-0.3, -0.5)));
  if (g.look.w > 0.5) { ash = vec3f(0.075, 0.078, 0.095) * (0.7 + 0.9 * fract(seed * 5.3)) * (1.0 + 0.9 * dot(g.at, vec2f(-0.3, -0.5))) + 0.22 * step(0.86, fract(seed * 9.1)) * smoothstep(0.5, 0.0, length(g.at + vec2f(0.3, 0.4))); }
  var fire_ = mix(vec3f(0.55, 0.07, 0.01), vec3f(1.25, 0.36, 0.04), smoothstep(0.18, 0.50, heat)); fire_ = mix(fire_, vec3f(1.55, 1.05, 0.42), smoothstep(0.55, 0.95, heat));
  let on = smoothstep(0.06, 0.34, heat); let cover = clamp(0.5 - d / pixel, 0.0, 1.0);
  return Three(vec4f(ash * (1.0 - 0.6 * on) + fire_ * on * (1.0 - 0.35 * rim), cover), vec4f(vec3f(1.0, 0.36, 0.08) * heat * heat * 2.2 * view.light.x, max(6.0 * pow(view.light.y, 2.5), 0.02) * 0.5) * cover, vec4f(vec3f(1.0), cover));
}

// ---- Behind the bodies: the floor, and the water.
struct Full { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vsFull(@builtin(vertex_index) n: u32) -> Full { let p = vec2f(f32((n << 1u) & 2u), f32(n & 2u)); return Full(vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), p); }
@fragment fn fsBack(s: Full) -> Two {
  let p = view.map.xy + s.uv * view.map.zw;
  if (p.y > view.room.z) { return Two(vec4f(vec3f(0.40, 0.41, 0.44) * (0.8 + 0.25 * noise(p * vec2f(5.0, 40.0))), 1.0), vec4f(0.0, 0.0, 0.0, 6.0)); }
  // Only what the water does to the light: throughWater() draws it.
  // Smoke stops some light too.
  let wet = soaks(s.uv); let cloud = textureSampleLevel(mist, smooth_, s.uv, 0.0); if (wet <= 0.0 && cloud.r < 0.01) { discard; }
  return Two(vec4f(0.0), vec4f(0.0, 0.0, 0.0, wet + view.light.y * (0.006 * cloud.r + 0.020 * cloud.g)));
}
// Shadow of the bodies on the wall behind them: their outline on a quarter of the size, softened across then down.
@fragment fn fsMask(s: Full) -> @location(0) vec4f {
  let px = 1.0 / view.room.xy; var sum = 0.0;
  for (var i = 0; i < 4; i++) {
    let q = s.uv + (vec2f(f32(i & 1), f32(i >> 1u)) * 2.0 - 1.0) * px; let glows = textureSampleLevel(medium, smooth_, q, 0.0).rgb;
    sum += smoothstep(0.90, 1.0, textureSampleLevel(scene, smooth_, q, 0.0).a) * (1.0 - smoothstep(0.1, 0.4, max(glows.r, max(glows.g, glows.b))));
  }
  return vec4f(0.25 * sum);
}
fn soften(uv: vec2f, way: vec2f) -> vec4f {
  var sum = 0.0; var all = 0.0;
  for (var i = -5; i <= 5; i++) { let o = f32(i) * 0.024; let w = exp(-170.0 * o * o); sum += w * textureSampleLevel(shade, smooth_, uv + way * o / view.map.zw, 0.0).r; all += w; }
  return vec4f(sum / all);
}
@fragment fn fsAcross(s: Full) -> @location(0) vec4f { return soften(s.uv, vec2f(1.0, 0.0)); }
@fragment fn fsDown(s: Full) -> @location(0) vec4f { return soften(s.uv, vec2f(0.0, 1.0)); }
// ---- The last picture. Water and fire are laid over the lit scene: water bends, tints and mirrors what is behind it, hot air makes it tremble.
fn room(uv: vec2f) -> vec3f {
  var c = textureSampleLevel(lit, smooth_, uv, 0.0).rgb;
  if (view.light.z > 0.0) { c *= 1.0 - 0.62 * view.light.z * (1.0 - textureSampleLevel(scene, smooth_, uv, 0.0).a) * textureSampleLevel(shade, smooth_, uv - vec2f(0.10, 0.15) / view.map.zw, 0.0).r; }
  return c;
}
fn solidAt(uv: vec2f) -> f32 { return textureSampleLevel(solid, smooth_, uv, 0.0).r; }
// Short shadow on the floor: how much of the 12 cm above this point a body fills. It fades as the body goes up.
fn resting(p: vec2f) -> f32 {
  let down = p.y - view.room.z; if (down > 0.13) { return 0.0; } var sum = 0.0;
  for (var i = 0; i < 6; i++) {
    let up = 0.01 + 0.02 * f32(i);
    for (var k = -1; k <= 1; k++) { let q = (vec2f(p.x - 0.3 * (up + down) + f32(k) * (0.01 + 0.5 * up), view.room.z - up) - view.map.xy) / view.map.zw; sum += solidAt(q) * textureSampleLevel(scene, smooth_, q, 0.0).a; }
  }
  return sum / 18.0 * smoothstep(0.13, 0.0, down);
}
// Thin bright lines that part and meet, as light does under moving water.
fn web(p: vec2f, t: f32) -> f32 {
  let q = p + 0.35 * vec2f(noise(p * 1.7 + vec2f(t, 3.0)), noise(p * 1.7 + vec2f(8.0, -t)));
  let a = 1.0 - abs(2.0 * noise(q * 2.3 + vec2f(0.6 * t, 0.2 * t)) - 1.0); let b = 1.0 - abs(2.0 * noise(q * 3.1 - vec2f(0.5 * t, 0.3 * t) + 20.0) - 1.0);
  return pow(a * b, 5.0) + 0.35 * pow(max(a, b), 14.0);
}
// How much the water moves around x: 0 at rest, 1 among waves. The light under still water is faint and slow.
fn stirAt(x: f32) -> f32 {
  let n = pools[0].z; if (n < 2.0) { return 0.0; } let k = clamp((x - pools[0].x) / pools[0].y - 0.5, 0.0, n - 1.01); let i = 1u + 2u * u32(k); return mix(pools[i].z, pools[i + 2u].z, fract(k));
}
fn dance(p: vec2f, stir: f32) -> f32 { let q = p * vec2f(0.8, 1.3); return (1.0 - stir) * CALM * web(q, 0.12 * view.room.w) + stir * 1.25 * web(q, 0.40 * view.room.w); }
// What a thickness of water lets through, and the light it sends back by itself.
fn drink(c: vec3f, light: f32, path: f32, dye: vec3f, oily: f32) -> vec3f {
  let most = max(dye.r, max(dye.g, dye.b)); let ink = dye * min(1.0, 2.4 / max(most, 1e-4)); let murk = 1.0 - exp(-0.9 * most);
  let water = exp(-vec3f(0.70, 0.17, 0.075) * path); let body = c * water + vec3f(0.06, 0.27, 0.38) * light * (1.0 - water.r);
  let dyed = body * exp(-1.1 * ink) + light * exp(-1.6 * dye / max(most, 1e-4)) * murk * 0.55;
  let gold = c * exp(-vec3f(0.10, 0.42, 1.9) * (0.35 + 0.55 * path)) + vec3f(0.30, 0.17, 0.02) * light * (1.0 - exp(-path));
  return mix(mix(body, dyed, smoothstep(0.0, 0.05, most)), gold, oily);
}
fn poolAt(x: f32) -> array<vec4f, 2> {
  let k = floor((x - pools[0].x) / pools[0].y); if (k < 0.0 || k >= pools[0].z) { return array<vec4f, 2>(vec4f(1e6, 0.0, 0.0, 0.0), vec4f(0.0)); }
  let i = 1u + 2u * u32(k); return array<vec4f, 2>(pools[i], pools[i + 1u]);
}
// A body under water is seen through some of it: tinted, and moved by the waves.
// 1 at the outline of a body, 0 further inside than 12 cm.
fn rim(uv: vec2f) -> f32 {
  var sum = 0.0; for (var i = 0; i < 8; i++) { let a = 0.785398 * f32(i); sum += solidAt(uv + select(0.06, 0.12, (i & 1) == 1) * vec2f(cos(a), sin(a)) / view.map.zw); } return min(1.0, 2.0 - 0.25 * sum);
}
fn sunk(c: vec3f, uv: vec2f, p: vec2f) -> vec3f {
  let pool = poolAt(p.x); let depth = p.y - pool[0].x; let cover = smoothstep(0.0, 0.05, depth) * step(p.y, pool[0].y); if (cover <= 0.0) { return c; }
  if (pool[0].w > 0.5) { return mix(c, c * mix(vec3f(1.0), pool[1].rgb / max(max(pool[1].r, max(pool[1].g, pool[1].b)), 0.05), 0.35), cover); }
  let t = view.room.w; let stir = stirAt(p.x); let seen = uv + 0.055 * mix(0.35, 1.0, stir) * smoothstep(0.0, 0.2, depth) * mix(0.12, 1.0, rim(uv)) * (vec2f(noise(p * vec2f(2.2, 4.0) + vec2f(0.5 * t, t)), noise(p * vec2f(3.0, 2.4) + vec2f(7.0 - 0.6 * t, 0.8 * t))) - 0.5) / view.map.zw;
  let b = select(c, room(seen), solidAt(seen) > 0.95); let light = dot(c, vec3f(0.3, 0.5, 0.2));
  return mix(c, drink(b, light, (0.22 + 0.45 * depth) * mix(1.5, 0.12, view.water.y), 0.6 * pool[1].rgb, 0.0) + light * view.water.z * exp(-0.55 * depth) * vec3f(0.55, 0.85, 0.90) * 0.35 * dance(p, stir), cover);
}
fn throughWater(behind: vec3f, uv: vec2f, p: vec2f, pool: vec4f) -> vec3f {
  let size = view.map.zw; let t = view.room.w; let stir = stirAt(p.x);
  // Drops stay a little away from a wall: the water is drawn up to it.
  let f = pool.r * (1.0 + 0.20 * (solidAt(uv + vec2f(0.045, 0.0) / size) + solidAt(uv - vec2f(0.045, 0.0) / size) + solidAt(uv + vec2f(0.09, 0.0) / size) + solidAt(uv - vec2f(0.09, 0.0) / size))); let px = 1.5 / vec2f(textureDimensions(field));
  let grad = vec2f(textureSampleLevel(field, smooth_, uv + vec2f(px.x, 0.0), 0.0).r - textureSampleLevel(field, smooth_, uv - vec2f(px.x, 0.0), 0.0).r,
    textureSampleLevel(field, smooth_, uv + vec2f(0.0, px.y), 0.0).r - textureSampleLevel(field, smooth_, uv - vec2f(0.0, px.y), 0.0).r) / (2.0 * px * size);
  let steep = length(grad); let cover = clamp(0.5 + (f - SURFACE) / (max(steep, 1.5) * size.y / view.room.y), 0.0, 1.0);
  if (cover <= 0.0) { return behind; }
  // Round where the water ends in the air, flat against a wall.
  let out = -grad / max(steep, 1e-4); let inner = clamp((f - SURFACE) / 0.46, 0.0, 1.0);
  let edge = (1.0 - inner) * smoothstep(0.5, 3.0, steep) * (1.0 - max(solidAt(uv + out * 0.07 / size), solidAt(uv + out * 0.13 / size)));
  let depth = pool.g / pool.r; let foam = max(pool.b, 0.0) / pool.r; let melted = pool.a / pool.r; let mixed = textureSampleLevel(stain, smooth_, uv, 0.0) / pool.r * vec4f(vec3f(1.0 - melted), 1.0); let oily = smoothstep(0.38, 0.62, mixed.a); let deep = smoothstep(0.0, 0.30, depth);
  // What is behind, moved by the slope of the surface and by the waves.
  let wave = vec2f(noise(p * vec2f(2.2, 4.0) + vec2f(0.5 * t, t)), noise(p * vec2f(3.0, 2.4) + vec2f(7.0 - 0.6 * t, 0.8 * t))) - 0.5;
  let seen = uv + (0.10 * mix(0.35, 1.0, stir) * wave * inner - 0.16 * edge * out) / size;
  var c = select(room(seen), behind, solidAt(seen) > 0.05); let light = dot(c, vec3f(0.3, 0.5, 0.2));
  // Water drinks red first, then green: the more water, the bluer.
  let path = mix(0.35, 1.0, inner) * mix(0.16, 1.0, smoothstep(0.0, 0.12, depth)) * (1.3 + 1.1 * depth) * mix(1.9, 0.12, view.water.y);
  c = drink(c, light, select(path, max(path, 0.8 * inner), mixed.a > 0.3), mixed.rgb / max(1.0 - mixed.a, 0.25), oily);
  // Where oil and water meet, a bright line over a dark one.
  let seam = 1.0 - abs(2.0 * smoothstep(0.30, 0.70, mixed.a) - 1.0); c *= 1.0 - 0.25 * seam * inner * step(0.5, mixed.a); c += light * 0.22 * seam * inner * step(mixed.a, 0.5);
  // Under the surface: light dances, and falls in slanted shafts.
  let slant = p.x + 0.38 * depth; let shaft = noise(vec2f(slant * 2.4 + 0.25 * t, 0.3 * t)) * noise(vec2f(slant * 5.3 - 0.35 * t, 4.0 + 0.2 * t));
  c += light * view.water.z * deep * exp(-0.55 * depth) * (1.0 - 0.75 * oily) * exp(-0.8 * mixed.rgb) * (vec3f(0.55, 0.85, 0.90) * 0.30 * dance(p, stir) + vec3f(0.35, 0.60, 0.65) * mix(0.5, 1.0, stir) * 0.9 * shaft);
  // Seen from below, the surface is a mirror; seen from the side, a thin bright line over a dark one.
  let shine = view.water.z * light; let up = clamp(-out.y, 0.0, 1.0);
  c *= 1.0 + 0.55 * edge * out.y * (1.0 - 0.6 * deep) - 0.22 * edge * (1.0 - edge);
  // Just below, the mirror brings back a pale band.
  c = mix(c, light * vec3f(0.62, 0.86, 0.94), 0.45 * min(view.water.z, 1.0) * smoothstep(0.0, 0.03, depth) * smoothstep(0.16, 0.0, depth) * (0.5 + noise(vec2f(p.x * 3.0 + 0.6 * t, p.y * 22.0 - 0.5 * t))));
  let n = normalize(vec3f(out * edge * 1.3, 0.55)); let glint = pow(max(dot(n, normalize(vec3f(-0.38, -0.62, 1.686))), 0.0), 40.0);
  let ripple = 0.35 + 0.9 * noise(vec2f(p.x * 5.0 - 0.8 * t, 0.7 * t));
  // A drop or a trickle in the air: narrow, unlike a pool. It catches the lamps above it, even in front of a dark wall, and gathers their light on its far side.
  let near = 0.22 / size; let side = max(textureSampleLevel(field, smooth_, uv + vec2f(near.x, 0.0), 0.0).r, textureSampleLevel(field, smooth_, uv - vec2f(near.x, 0.0), 0.0).r);
  let free = smoothstep(SURFACE, 0.5 * SURFACE, side) * smoothstep(0.05, 0.0, depth) * (1.0 - melted);
  if (free > 0.0) {
    let above = max(textureSampleLevel(lit, smooth_, uv - vec2f(0.6, 1.0) / size, 0.0).rgb, textureSampleLevel(lit, smooth_, uv - vec2f(1.6, 2.4) / size, 0.0).rgb); let lamp = max(light, dot(above, vec3f(0.3, 0.5, 0.2))); let faces = dot(out, vec2f(-0.52, -0.85));
    c += free * edge * lamp * view.water.z * vec3f(0.95, 1.05, 1.10) * (0.9 * pow(max(faces, 0.0), 3.0) + 0.45 * pow(max(-faces, 0.0), 2.0));
  }
  c += shine * (vec3f(0.95, 1.05, 1.10) * (1.15 * pow(edge, 2.0) * up * ripple + 0.35 * pow(edge, 4.0)) + 0.6 * glint);
  // Foam: many small bubbles, white because they send all the light back.
  let bubbles = 0.6 * noise(p * 15.0 + vec2f(0.0, 0.8 * t)) + 0.4 * noise(p * 38.0 - vec2f(0.5 * t, 0.0)); let white = smoothstep(0.95 - 0.9 * foam, 1.30 - 0.9 * foam, bubbles + 0.25) * smoothstep(0.12, 0.42, foam);
  c = mix(c, light * vec3f(1.42, 1.52, 1.56) * (0.78 + 0.40 * bubbles), 0.90 * white);
  // Melted wax lets no light through: its own colour, thick and shiny. Syrup is a jelly that runs: what is behind shows through its colour, more so where it is thin.
  if (melted > 0.05) {
    let tint = textureSampleLevel(stain, smooth_, uv, 0.0).rgb / max(pool.a, 1e-3); let clear = clamp(-pool.b / max(pool.a, 1e-3), 0.0, 1.0);
    var thick = tint * max(light, 0.25) * (2.10 + 0.30 * edge * -out.y) + shine * (0.30 * pow(edge, 3.0) * up + 0.5 * glint);
    if (clear > 0.0) {
      let skin = 1.0 - inner; let own = tint * max(light, 0.08) * (1.80 + 0.40 * smoothstep(0.0, 0.8, depth) - 0.45 * skin) + 0.10 * light * skin;
      let through = room(uv - 0.16 * edge * out / size) * mix(vec3f(1.0), tint / max(max(tint.r, max(tint.g, tint.b)), 0.05), 0.40);
      let wide = max(pow(max(dot(n, normalize(vec3f(-0.38, -0.62, 1.686))), 0.0), 14.0) - 0.32, 0.0);
      thick = mix(thick, mix(through, own, mix(0.75, 0.66, inner)) + shine * (0.40 * pow(edge, 3.0) * up + 0.55 * wide), clear);
    }
    c = mix(c, thick, smoothstep(0.35, 0.62, melted));
  }
  return mix(behind, c, cover);
}
// All the flames of a burner are one fire: torn by the same rising noise, coloured by its heat.
fn burning(p: vec2f, uv: vec2f) -> vec4f {
  let t = view.room.w; let near = textureSampleLevel(fire, smooth_, uv, 0.0); if (near.b < 0.002) { return vec4f(0.0); }
  let high = near.g / near.b; let lean = near.a / near.b; let foot = p.x - lean * high / length(vec2f(1.0, lean)); // where this gas left the burner
  let climb = 2.1 * pow(high + 0.05, 0.72);
  let sway = vec2f(noise(vec2f(foot * 1.3, climb * 1.1 - 1.7 * t)), noise(vec2f(foot * 3.1 + 9.0, climb * 2.3 - 3.1 * t))) - 0.5;
  let gas = textureSampleLevel(fire, smooth_, uv + vec2f((0.34 * sway.x + 0.16 * sway.y) * min(high, 0.8), 0.0) / view.map.zw, 0.0);
  let fuel = min(gas.r, 1.0); if (fuel < 0.004) { return vec4f(0.0); }
  let x = foot + (0.42 * sway.x + 0.20 * sway.y) * high; let grow = min(high, 0.75);
  let tongues = noise(vec2f(x * 5.6, climb * 0.95 - 2.0 * t)); let torn = noise(vec2f(x * 12.0 + 3.0, climb * 2.2 - 4.2 * t)); let wisps = noise(vec2f(x * 27.0, climb * 4.6 - 7.0 * t));
  let puff = 0.84 + 0.26 * noise(vec2f(p.x * 0.7, 1.9 * t)); // the whole fire breathes
  let body = fuel * (0.98 - 1.05 * high / puff) + (tongues - 0.50) * (0.30 + 1.45 * grow) + (torn - 0.5) * (0.16 + 0.62 * grow) + (wisps - 0.5) * (0.08 + 0.24 * grow) - 0.06 - 1.1 * max(high - 0.95, 0.0);
  let threads = 0.72 + 0.56 * noise(vec2f(x * 17.0 + 40.0, climb * 1.5 - 3.4 * t));
  // Oil burns badly: a redder flame, less bright in its middle, with sooty tips.
  let oil = clamp(textureSampleLevel(beams, smooth_, uv, 0.0).a / near.b, 0.0, 1.0);
  let hot = clamp(body, 0.0, 1.0) * smoothstep(0.0, 0.4, fuel) * threads * (1.0 - 0.18 * oil); let a = smoothstep(0.0, 0.42 - 0.14 * oil, hot);
  var color = mix(vec3f(0.80, 0.15, 0.02), vec3f(1.10, 0.42, 0.06), smoothstep(0.02, 0.22, hot)); color = mix(color, vec3f(1.30, 0.78, 0.22), smoothstep(0.18, 0.50, hot)); color = mix(color, vec3f(1.50, 1.24, 0.74), smoothstep(0.50, 0.95, hot));
  color = mix(color, color * mix(vec3f(0.42, 0.34, 0.40), vec3f(1.0, 0.90, 0.72), smoothstep(0.02, 0.30, hot)), oil);
  // At the mouth of the burner the gas is not burning yet: blue, and nearly clear.
  let blue = smoothstep(0.20, 0.05, high) * (1.0 - oil); color = mix(color, vec3f(0.05, 0.33, 1.0), blue);
  // A faint glow fills the gaps between the tongues.
  let glow = 0.16 * fuel * smoothstep(0.95, 0.1, high); return vec4f(mix(vec3f(1.05, 0.45, 0.10), color, smoothstep(0.0, 0.2, a)), max(a * mix(0.90, 0.58, blue), glow));
}
@fragment fn fsEnd(s: Full) -> @location(0) vec4f {
  let p = view.map.xy + s.uv * view.map.zw; let t = view.room.w; var uv = s.uv;
  let gas = textureSampleLevel(fire, smooth_, uv, 0.0); let rise = gas.g / max(gas.b, 1e-4); let haze = gas.b * smoothstep(0.2, 0.7, rise) * smoothstep(2.2, 1.0, rise);
  if (haze > 0.01) { uv += min(haze, 1.0) * 0.020 * (vec2f(noise(p * vec2f(7.0, 4.0) + vec2f(0.0, 5.0 * t)), noise(p * vec2f(6.0, 5.0) + vec2f(9.0, 5.6 * t))) - 0.5) / view.map.zw; }
  var c = room(uv); let hidden = solidAt(uv); if (hidden > 0.0 && p.y < view.room.z) { c = mix(c, sunk(c, uv, p), hidden); } if (p.y > view.room.z) { c *= 1.0 - 0.5 * resting(p); } let bare = 1.0 - solidAt(s.uv); let pool = textureSampleLevel(field, smooth_, s.uv, 0.0);
  if (bare > 0.0) {
    if (pool.r > 0.2 && p.y < view.room.z) { c = mix(c, throughWater(c, s.uv, p, pool), bare); }
  }
  // Steam and smoke, lit from the top left like the bodies: bright where the light enters, dark behind, red above a fire. A thin part of them passes before the bodies.
  let size = view.map.zw; let at = s.uv - textureSampleLevel(mistSpeed, smooth_, s.uv, 0.0).xy * view.tone.w / size;
  // On the wall behind, a soft shadow.
  if (view.light.z > 0.0 && bare > 0.0) { let o = 0.05 / size; let far = at - vec2f(0.16, 0.24) / size; let over = 0.25 * (textureSampleLevel(mist, smooth_, far + o, 0.0).r + textureSampleLevel(mist, smooth_, far - o, 0.0).r + textureSampleLevel(mist, smooth_, far + vec2f(o.x, -o.y), 0.0).r + textureSampleLevel(mist, smooth_, far + vec2f(-o.x, o.y), 0.0).r); c *= 1.0 - 0.45 * view.light.z * bare * (1.0 - exp(-0.8 * over)); }
  let cloud = textureSampleLevel(mist, smooth_, at, 0.0); let dark = clamp(cloud.g / max(cloud.r, 1e-3), 0.0, 1.0);
  if (cloud.r > 0.003) {
    let inner = textureSampleLevel(mistLight, smooth_, at, 0.0); let o = vec2f(0.022, 0.034) / size;
    let relief = clamp((textureSampleLevel(mist, smooth_, at + o, 0.0).r - textureSampleLevel(mist, smooth_, at - o, 0.0).r) / (0.35 + cloud.r), -1.0, 1.0);
    // The colour of the room around it, so that a coloured lamp colours the smoke.
    let wide = 0.45 / size; let around = 0.25 * (textureSampleLevel(lit, smooth_, at + vec2f(wide.x, 0.0), 0.0).rgb + textureSampleLevel(lit, smooth_, at - vec2f(wide.x, 0.0), 0.0).rgb + textureSampleLevel(lit, smooth_, at + vec2f(0.0, wide.y), 0.0).rgb + textureSampleLevel(lit, smooth_, at - vec2f(0.0, wide.y), 0.0).rgb);
    let grey = dot(around, vec3f(0.3, 0.5, 0.2)); let room_ = max(mix(vec3f(grey), around, 0.90), vec3f(0.06));
    let through = exp(-mix(1.0, 1.7, dark) * inner.r); let albedo = mix(vec3f(1.0, 1.01, 1.02), vec3f(0.135, 0.128, 0.125), smoothstep(0.0, 1.0, pow(dark, 0.65)));
    var tone = room_ * albedo * (0.62 + 0.98 * through) * (1.0 + 0.32 * relief);
    tone += vec3f(1.25, 0.42, 0.09) * min(inner.g, 1.2) * mix(0.34, 0.20, dark) * (1.0 + 0.5 * relief) * view.light.x;
    // Steam is thinner than smoke.
    c = mix(c, tone, (1.0 - exp(-mix(0.95, 1.5, smoothstep(0.0, 0.2, dark)) * cloud.r)) * mix(0.45, 1.0, bare));
  }
  var fired = 0.0; if (bare > 0.0) { let f = burning(p, s.uv); fired = f.a * bare; c = mix(c, f.rgb, fired); }
  // A beam shows better in smoke, up to a limit: its narrowest place stays the brightest. Soot drinks it, a thick flame hides most of it, and what is bright already gets no more.
  let veil = 1.0 - exp(-cloud.r); let ray = textureSampleLevel(beams, smooth_, s.uv, 0.0).rgb * view.light.x * (1.0 - 0.60 * veil * smoothstep(0.2, 0.9, dark)) * (1.0 - 0.60 * fired); let much = max(max(ray.r, max(ray.g, ray.b)), 1e-4);
  c += ray * (1.0 + 0.22 * (1.0 - exp(-10.0 * veil * (1.0 - 0.7 * dark) * much)) / much * smoothstep(1.2, 0.5, dot(c, vec3f(0.3, 0.5, 0.2))));
  c *= view.water.w;
  c = mix(vec3f(dot(c, vec3f(0.2126, 0.7152, 0.0722))), c, view.tone.y);
  c = max((c - 0.38) * view.tone.x + 0.38, vec3f(0.0));
  c = select(c, 0.78 + 0.22 * (1.0 - exp(-(c - 0.78) / 0.32)), c > vec3f(0.78));
  let edge = length((s.uv - 0.5) * vec2f(1.0, 0.85)); c *= 1.0 - view.tone.z * smoothstep(0.35, 0.80, edge);
  return vec4f(c + (hash(s.pos.xy) - 0.5) / 255.0, 1.0);
}`;

export async function makeRenderer(device, canvas) {
  const format = navigator.gpu.getPreferredCanvasFormat(), context = canvas.getContext("webgpu");
  context.configure({ device, format, alphaMode: "opaque" });
  const module = device.createShaderModule({ label: "etabli", code: shader });
  const over = { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" } }, plus = { color: { dstFactor: "one" }, alpha: { dstFactor: "one" } };
  const pipeline = (vertex, fragment, targets, topology = "triangle-strip") => device.createRenderPipelineAsync({ label: "etabli:" + fragment, layout: "auto", vertex: { module, entryPoint: vertex }, fragment: { module, entryPoint: fragment, targets }, primitive: { topology } });
  const two = [{ format: "rgba16float", blend: over }, { format: "rgba16float" }], still = { format: "r8unorm", writeMask: 0 };
  // The ghost of the shape about to be placed gives no light and casts no shadow.
  const [spots, gas, back, body, bent, ghost, puff, rays, grain, end, mask, across, down, radiance, smoke] = await Promise.all([
    pipeline("vsSpot", "fsSpot", [{ format: "rgba16float", blend: plus }, { format: "rgba16float", blend: plus }]), pipeline("vsGas", "fsGas", [{ format: "rgba16float", blend: plus }, { format: "rgba16float", blend: plus }]), pipeline("vsFull", "fsBack", [...two, still], "triangle-list"), pipeline("vsBody", "fsBody", [...two, { format: "r8unorm", blend: over }]), pipeline("vsSoft", "fsBody", [...two, { format: "r8unorm", blend: over }], "triangle-list"),
    pipeline("vsBody", "fsBody", [two[0], { format: "rgba16float", writeMask: 0 }, still]), pipeline("vsPuff", "fsPuff", [two[0], { format: "rgba16float", blend: plus }, still]), pipeline("vsRay", "fsRay", [{ format: "rgba16float", blend: plus }]), pipeline("vsGrain", "fsGrain", [...two, { format: "r8unorm", blend: over }]), pipeline("vsFull", "fsEnd", [{ format }], "triangle-list"),
    ...["fsMask", "fsAcross", "fsDown"].map(name => pipeline("vsFull", name, [{ format: "r8unorm" }], "triangle-list")), makeRadiance(device), makeSmoke(device)
  ]);
  const buffer = (size, usage) => device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST });
  const view = buffer(80, GPUBufferUsage.UNIFORM), cards = buffer(CARDS * FLOATS * 4, GPUBufferUsage.STORAGE), levels = buffer((1 + 2 * COLUMNS) * 16, GPUBufferUsage.STORAGE), drops = buffer(5000 * 48, GPUBufferUsage.STORAGE), puffs = buffer(PUFFS * 32, GPUBufferUsage.STORAGE), lines = buffer(MAX_LINES * 32, GPUBufferUsage.STORAGE), grains = buffer(EMBERS * 16, GPUBufferUsage.STORAGE), grainData = new Float32Array(EMBERS * 4);
  const skin = buffer(SKIN * 24, GPUBufferUsage.STORAGE), skinData = new Float32Array(SKIN * 6), bends = []; // bends: card, first corner and corners of each soft body
  const viewData = new Float32Array(20), cardData = new Float32Array(CARDS * FLOATS), dropData = new Float32Array(5000 * 12), poolData = new Float32Array(4 + 8 * COLUMNS), puffData = new Float32Array(PUFFS * 8);
  const eaten = device.createTexture({ size: [GRID, GRID, SLOTS], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }), eatenView = eaten.createView({ dimension: "2d-array" }), eatenData = new Uint8Array(4 * GRID * GRID);
  const slots = Array(SLOTS).fill(null), drawn = new Int32Array(SLOTS); // which cells each layer shows, and at which version
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  const owned = new Map(); // view → texture, to free it at the next size
  const texture = (w, h, format_) => { const t = device.createTexture({ size: [w, h], format: format_, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING }), v = t.createView(); owned.set(v, t); return v; };
  const nothing = texture(1, 1, "rgba16float"); // Sillage gives its ink and its walls here
  const group = (pipe, list) => device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: list.map(([binding, resource]) => ({ binding, resource: resource instanceof GPUBuffer ? { buffer: resource } : resource })) });
  const clock = device.features.has("timestamp-query") ? { set: device.createQuerySet({ type: "timestamp", count: 2 }), sum: device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }), read: device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), busy: false } : null;
  let targets = null, count = 0, gpuMs = null;

  function resize(w, h) {
    if (targets?.w === w && targets.h === h) return;
    canvas.width = w; canvas.height = h;
    for (const v of targets?.views ?? []) { owned.get(v).destroy(); owned.delete(v); }
    const scene = texture(w, h, "rgba16float"), medium = texture(w, h, "rgba16float"), solid = texture(w, h, "r8unorm"), [field, stain, fire] = [0, 1, 2].map(() => texture(Math.ceil(w / 2), Math.ceil(h / 2), "rgba16float")), beams = texture(Math.ceil(w / 2), Math.ceil(h / 2), "rgba16float"), [shadeA, shadeB] = [0, 1].map(() => texture(Math.ceil(w / 4), Math.ceil(h / 4), "r8unorm"));
    targets = { w, h, scene, medium, solid, field, stain, fire, beams, shadeA, shadeB, views: [scene, medium, solid, field, stain, fire, beams, shadeA, shadeB], groups: { spots: group(spots, [[0, view], [2, drops]]), back: null, body: group(body, [[0, view], [1, cards], [3, field], [4, sampler], [17, eatenView]]), bent: group(bent, [[0, view], [1, cards], [3, field], [4, sampler], [17, eatenView], [21, skin]]), ghost: group(ghost, [[0, view], [1, cards], [3, field], [4, sampler], [17, eatenView]]), puff: group(puff, [[0, view], [9, puffs]]), gas: group(gas, [[0, view], [9, puffs]]), rays: group(rays, [[0, view], [10, lines]]), grain: group(grain, [[0, view], [20, grains]]), end: null,
      mask: group(mask, [[0, view], [4, sampler], [6, scene], [7, medium]]), across: group(across, [[0, view], [4, sampler], [8, shadeA]]), down: group(down, [[0, view], [4, sampler], [8, shadeB]]) }, lit: null };
  }
  // Layer of the picture of these cells, 0 when all are taken.
  function layerOf(cells, soft) {
    let at = slots.indexOf(cells); if (at < 0) { at = slots.indexOf(null); if (at < 0) return 0; slots[at] = cells; drawn[at] = -1; }
    if (drawn[at] !== cells.version) { drawn[at] = cells.version; drawCells(cells, eatenData, soft); device.queue.writeTexture({ texture: eaten, origin: [0, 0, at] }, eatenData, { bytesPerRow: 4 * GRID, rowsPerImage: GRID }, [GRID, GRID]); }
    return at + 1;
  }
  function card(x, y, cos, sin, look, reach, color, kind, glow = 0, wet = 0, seed = 0, mark = 0, cells = null, soft = false, cut = null) {
    if (count >= CARDS) return;
    if (cut) cut.forEach(([nx, ny, far], i) => { const at = FLOATS * count + 24 + 2 * i; cardData[at] = Math.atan2(ny, nx); cardData[at + 1] = far; });
    cardData.set([x, y, cos, sin, look[0], look[1], look[2], look[3], color[0], color[1], color[2], kind, glow, wet, Math.ceil(reach * 100) + Math.min(seed, .99), mark, cells?.x0 ?? 0, cells?.y0 ?? 0, cells?.sx ?? 1, cells?.sy ?? 1, cells ? layerOf(cells, soft) : 0, cells?.nx ?? 1, cells?.ny ?? 1, cut?.length ?? 0], FLOATS * count++);
  }
  // `eye`: metres of the left top corner and metres per pixel. `ahead`: seconds since the last step, so that motion stays even on any screen.
  function frame(world, { eye, light, ghostOf = null, marked = null, ahead = 0, image, time = 0 }) {
    const { w, h } = targets;
    viewData.set([eye.x, eye.y, w * eye.scale, h * eye.scale, w, h, world.floor ? 9.88 : 99, time,
      image.lamps, image.shadow, image.wall, image.detail, image.relief, image.clear, image.shine, image.exposure, image.contrast, image.colour, image.corners, 0]);
    device.queue.writeBuffer(view, 0, viewData);
    count = 0; for (let i = 0; i < SLOTS; i++) if (slots[i] && ![...world.bodies, ...world.soft.list].some(b => b.cells === slots[i])) slots[i] = null;
    for (const b of world.bodies) if (!b.node) {
      const turn = b.spin * ahead, cos = b.cos - b.sin * turn, sin = b.sin + b.cos * turn;
      card(b.x + b.vx * ahead, b.y + b.vy * ahead, cos, sin, b.look, b.reach, b.color, b.kind, b.glow, b.shape === "projector" || b.shape === "fan" ? b.beam : b.shape === "cooler" ? b.chill : b.shape === "boiler" ? Math.min(1, (b.press ?? 0) / 40) : b.shape === "aerostat" ? (b.fire ? 1 : 0) : b.shape === "switch" ? b.beam : b.shape === "coil" ? Math.min(1, .5 * Math.abs(b.power ?? 0)) : b.burning ? b.fed : b.wet, b.seed, (b === marked ? 1 : 0) + (b.burning ? 4 : 0) + Math.min(.99, b.char), b.cells, !!b.material.melts || b.shape === "lump", b.spec.cut);
      if (b.squash) cardData.set(b.squash, FLOATS * (count - 1) + 18);
    }
    const stiff = count; let corners = 0; bends.length = 0;
    for (const b of world.soft.list) { const [cos, sin] = world.soft.turnOf(b), n = world.soft.draw(b, skinData, corners, ahead); if (!n) continue; bends.push([count, corners, n]); corners += n; card(b.x, b.y, cos, sin, b.look, b.reach, b.color, b.nodes[0].kind, b.glow, b.wet ?? 0, b.seed, (b === marked?.soft ? 1 : 0) + (b.flames?.length ? 4 : 0) + .99 * Math.max(0, b.fresh ?? 0), b.cells, false, b.spec.cut); }
    if (corners) device.queue.writeBuffer(skin, 0, skinData, 0, 6 * corners);
    const pins = count;
    for (const l of world.links) if (!l.b && (l.a.look[0] > 3 || l.a.soft)) card(l.a.x, l.a.y, l.a.cos, l.a.sin, l.speed ? [2, .13, 6, 0] : l.locked ? [0, .09, .09, 0] : [1, .09, 0, 0], .13, l.speed ? [.96, .72, .30] : [.75, .78, .82], 0);
    // Each held end of a chain shows its nail or its ring.
    for (const c of world.chains.list) c.ends.forEach((end, i) => { if (!end.free) { const p = world.chains.endPlace(c, i); card(p.x + (end.item?.vx ?? 0) * ahead, p.y + (end.item?.vy ?? 0) * ahead, 1, 0, [1, .065, 0, 0], .065, [.82, .84, .88], 0); } });
    const solid = count;
    if (ghostOf) card(ghostOf.x, ghostOf.y, Math.cos(ghostOf.angle), Math.sin(ghostOf.angle), ghostOf.look, ghostOf.reach, ghostOf.color, ghostOf.kind, ghostOf.glow, 0, .3, 2);
    device.queue.writeBuffer(cards, 0, cardData, 0, count * FLOATS);
    const water = world.water, n = water.count;
    // A drop on its own is drawn stronger: its spot alone would stay below the surface level, and a rain of single drops would not be seen.
    for (let i = 0; i < n; i++) dropData.set([water.x[i] + water.vx[i] * ahead, water.y[i] + water.vy[i] * ahead + water.lift(i), water.vx[i], water.vy[i], SPOT_TOP * (1 + (water.fire[i] > 0 ? .34 : .55) * water.alone[i]), water.depth(i), water.oil[i] > 1 ? -(KINDS[water.oil[i]].clear ?? 0) : water.foam[i], water.alone[i], water.dye[0][i], water.dye[1][i], water.dye[2][i], Math.min(2, water.oil[i])], 12 * i);
    if (n) device.queue.writeBuffer(drops, 0, dropData, 0, 12 * n);
    const columns = water.pools(poolData.subarray(4), COLUMNS); poolData.set([water.poolStart, water.WIDE, columns, 0]);
    // Water also fills the sand below it.
    for (const b of world.bodies) if (b.kind === 8) {
      const at = 4 + 8 * Math.floor((b.x - water.poolStart) / water.WIDE); if (at < 4 || at >= 4 + 8 * columns) continue;
      // Against a wall the sand leaves no drop: its column takes the water of the next one.
      if (poolData[at] > 1e5 && b.wet > .9) { const next = [8, -8, 16, -16].map(k => at + k).find(k => k >= 4 && k < 4 + 8 * columns && poolData[k] < b.y); if (next) poolData.copyWithin(at, next, next + 8); }
      if (b.y > poolData[at] && b.y < poolData[at + 1] + 1.2) poolData[at + 1] = Math.max(poolData[at + 1], b.y + .06);
    }
    device.queue.writeBuffer(levels, 0, poolData, 0, 4 + 8 * columns);
    const heat = world.heat, g = targets.groups; let soft = 0;
    const puffAt = (...numbers) => { if (soft < PUFFS) puffData.set(numbers, 8 * soft++); };
    for (const f of heat.flames) if (f.item.fire || f.item.burning) { const low = f.tall < 1 ? .1 : .06, tall = (f.height + low) / 2; puffAt(f.x, f.y + low - tall, Math.max(.13, f.gap), tall, (f.item.oil ? 1 : 0) + Math.min(.99, 1 - f.tall), f.lean, f.room + low, f.free); }
    // The hottest embers still burn, with small flames.
    const embers = world.embers; for (let i = 0; i < embers.count; i++) { const strong = (embers.hot[i] - .70) / .3; if (strong > 0 && embers.seed[i] < .09) puffAt(embers.x[i], embers.y[i] - .10 - .16 * strong, .13, .13 + .16 * strong, .72, 0, .26 + .32 * strong, 1); }
    if (embers.powder) for (let i = 0; i < embers.count; i++) if (embers.fuel[i] > 0 && embers.fuel[i] < 1 && embers.seed[i] < .45) { const tall = .13 + .22 * embers.seed[i]; puffAt(embers.x[i], embers.y[i] - tall, .11, tall, .6, 0, 2 * tall, 1); }
    const flames = soft;
    // Steam, smoke, and the smoke of what is about to catch fire. `born`: a puff gives its smoke in its first moments.
    if (!smoke.size || targets.gasFor !== targets.solid || Math.abs(smoke.size.w - w * eye.scale) > 1e-3) { smoke.resize(w * eye.scale, h * eye.scale, targets.solid, targets.field); targets.gasFor = targets.solid; targets.lit = null; g.back = group(back, [[0, view], [3, targets.field], [4, sampler], [15, smoke.views.matter]]); }
    const young = old => old < .5 ? Math.min(1, 6 * old) * (1 - 2 * old) * 2 : 0;
    for (let i = 0; i < heat.count; i++) if (!heat.bubble[i]) {
      const old = heat.age[i], much = Math.min(1, .35 + .02 * (heat.hot[i] - 45));
      smoke.puff(heat.x[i], heat.y[i], .22 + .40 * (1 - Math.exp(-.7 * old)), .17, heat.vx[i], heat.vy[i], much, 3 * much * young(old), 0, 0);
    }
    const fumes = world.burning;
    for (let i = 0; i < fumes.count; i++) { const old = fumes.age[i]; smoke.puff(fumes.x[i], fumes.y[i], .20 + .45 * (1 - Math.exp(-.45 * old)), .19, fumes.vx[i], fumes.vy[i], 1.2 * Math.pow(1 - Math.min(1, old / fumes.life[i]), .7), 5 * young(old), fumes.soot[i], 5 * young(old), Math.max(.1, 1 - .5 * old)); } // an old puff lets the smoke go
    for (const b of world.bodies) if (b.ember > .05) { const near = Math.min(1, b.ember); for (let k = 0; k < 6; k++) { const old = (.55 * world.time + k / 6) % 1; smoke.puff(b.emberX + .10 * Math.sin(5 * old + 2 * k + world.time) * old, b.emberY - .05 - .9 * old, .12 + .20 * old, .08, 0, -.5, near * (1 - old), old < .3 ? 5 * near : 0, .1, 0); } }
    // The smoke that is left goes with the wind, and around what moves fast.
    if (world.wind.blows) for (let x = eye.x + .3; x < eye.x + w * eye.scale; x += .6) for (let y = eye.y + .3; y < 9.9; y += .6) { const air = world.wind.at(x, y); if (Math.hypot(air.x, air.y) > .3) smoke.sweep(x, y, .6, air.x, air.y); }
    for (const b of world.bodies) if (b.kind !== 8 && !b.fixed && Math.hypot(b.vx, b.vy) > .6) smoke.sweep(b.x, b.y, 1.5 * b.reach, b.vx, b.vy);
    for (let i = 0; i < heat.count; i++) if (heat.bubble[i]) { const r = .022 + .024 * heat.seed[i]; puffAt(heat.x[i] + heat.vx[i] * ahead, heat.y[i] + heat.vy[i] * ahead, r, r, 2, heat.seed[i], .8, 0); }
    const behind = soft; // what follows is drawn over the bodies
    // Each spot of light shines on its surroundings. Before the fire: a red point.
    const optics = world.optics;
    for (const f of world.oilfire.balls) if (f.age > 0) { const r = .26 + .34 * f.old; puffAt(f.x, f.y, r, r, 5, f.seed, f.old, 0); }
    // The current: points of light that run along the wires, faster when it is stronger.
    for (const c of world.chains.list) if (c.wire && Math.abs(c.amps ?? 0) > .02) {
      const line = world.chains.line(c), all = c.length, gap = .42, bright = Math.min(1, .45 + .4 * Math.abs(c.amps)); let done = 0, next = ((c.flow ?? 0) % gap + gap) % gap;
      for (let i = 1; i < line.length; i++) { const [ax, ay] = line[i - 1], [bx, by] = line[i], long = Math.hypot(bx - ax, by - ay) || 1e-6; for (; next < done + long; next += gap) { const t = (next - done) / long; puffAt(ax + t * (bx - ax), ay + t * (by - ay), .042, .042, 4, 2 * bright, 1.7 * bright, .7 * bright); } done += long; if (done > 2 * all) break; }
    }
    // A balloon that bursts: only a small shock.
    for (const p of world.air.pops) { const old = p.age / .25, r = p.r * (1 + 1.1 * Math.sqrt(old)); puffAt(p.x, p.y, r, r, 6, 0, old, 0); }
    // A blast: a flash that lights the room, and its shock. A fuse: a white point and sparks.
    for (const f of world.powder.flashes) { const big = 1.6 + 2.5 * f.power, glow = .24 * Math.max(0, 1 - f.age / .30) ** 2; if (glow > 0) puffAt(f.x, f.y, big, big, 3, glow, .72 * glow, .38 * glow); const old = f.age / (.30 + .2 * f.power), r = .3 + (2.6 + 4 * f.power) * Math.sqrt(old); if (old < 1) puffAt(f.x, f.y, r, r, 6, 0, old, 0); }
    for (const s of world.powder.sparks) {
      const shake = .85 + .3 * Math.sin(61 * time + 9 * s.x); puffAt(s.x, s.y, .075 * s.strong * shake, .075 * s.strong * shake, 4, 2, 1.45, .7); puffAt(s.x, s.y, .34, .34, 3, .20 * shake, .13 * shake, .05 * shake);
      for (let k = 0; k < 9; k++) { const clock_ = 2.6 * time + .377 * k, turn = Math.floor(clock_), old = clock_ - turn, a = 91.7 * Math.sin(12.9 * turn + 4.1 * k), far = (.10 + .34 * Math.abs(Math.sin(a * 1.7))) * s.strong * old, r = .016 * (1 - .8 * old); puffAt(s.x + far * Math.cos(a), s.y + far * Math.sin(a) + .30 * old * old, r, r, 4, 1.9, 1.1 - .6 * old, .4 * (1 - old)); }
    }
    for (const s of optics.spots) puffAt(s.x, s.y, .07, .07, 3, ...s.rgb.map(v => .055 * v * s.power));
    for (const b of world.bodies) if (b.ember > .05) {
      const near = Math.min(1, b.ember); puffAt(b.emberX, b.emberY, .05 + .07 * near, .05 + .07 * near, 4, 1.5 * near, .42 * near * near, .05 * near);
    }
    // Sparks of the burning bodies: each one starts from the top, shrinks, and lives one second. In the wind they are more, and leave a trail.
    for (const b of world.bodies) if (b.burning && b.char > .04 && b.fires?.length) {
      const trail = b.fed > .15 ? 6 : 1;
      for (let k = 0, all = 4 + Math.round(8 * b.fed); k < all; k++) {
        const clock_ = .9 * time + .618 * k + 7 * b.seed, turn = Math.floor(clock_), f = b.fires[Math.floor(Math.abs(Math.sin(91.7 * turn + 37 * k)) * b.fires.length) % b.fires.length], wind = world.wind.blows ? 1.3 * world.wind.at(f.wx, f.wy - .3).x : 0, up = (1.1 + .5 * Math.cos(13 * turn + k)) * (1 - .75 * b.fed);
        for (let j = 0; j < trail; j++) {
          const old = clock_ - turn - .005 * j; if (old < 0) break;
          const r = (.018 + .010 * b.fed) * (1 - .8 * old) * (1 - .13 * j); puffAt(f.wx + wind * old + .12 * Math.sin(6 * old + 5 * k + turn), f.wy - .1 - up * old, r, r, 4, 1.7, .75 - .35 * old, .16 * (1 - old));
        }
      }
    }
    for (let i = 0; i < embers.count; i++) grainData.set([embers.x[i] + embers.vx[i] * ahead, embers.y[i] + embers.vy[i] * ahead, embers.size[i], Math.floor(255 * embers.hot[i]) + (embers.fuel[i] > 0 ? 256 : 0) + .99 * embers.seed[i]], 4 * i);
    if (embers.count) device.queue.writeBuffer(grains, 0, grainData, 0, 4 * embers.count);
    if (optics.count) device.queue.writeBuffer(lines, 0, optics.lines, 0, 8 * optics.count);
    if (soft) device.queue.writeBuffer(puffs, 0, puffData, 0, 8 * soft);

    const encoder = device.createCommandEncoder(), timed = clock && !clock.busy;
    const wet = encoder.beginRenderPass({ colorAttachments: [{ view: targets.field, loadOp: "clear", storeOp: "store" }, { view: targets.stain, loadOp: "clear", storeOp: "store" }], ...(timed ? { timestampWrites: { querySet: clock.set, beginningOfPassWriteIndex: 0 } } : {}) });
    if (n) { wet.setPipeline(spots); wet.setBindGroup(0, g.spots); wet.draw(4, n); }
    wet.end();
    const smoking = encoder.beginRenderPass({ colorAttachments: [{ view: targets.fire, loadOp: "clear", storeOp: "store" }, { view: targets.beams, loadOp: "clear", storeOp: "store" }] });
    if (flames) { smoking.setPipeline(gas); smoking.setBindGroup(0, g.gas); smoking.draw(4, flames); }
    smoking.end();
    device.queue.writeBuffer(view, 76, new Float32Array([smoke.step(encoder, eye, world.floor, world.time, image.smoke)]));
    const shining = encoder.beginRenderPass({ colorAttachments: [{ view: targets.beams, loadOp: "load", storeOp: "store" }] });
    if (optics.count) { shining.setPipeline(rays); shining.setBindGroup(0, g.rays); shining.draw(4, optics.count); }
    shining.end();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: targets.scene, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }, { view: targets.medium, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }, { view: targets.solid, loadOp: "clear", storeOp: "store" }] });
    pass.setPipeline(back); pass.setBindGroup(0, g.back); pass.draw(3);
    for (const [from, to] of [[0, behind]]) if (to > from) { pass.setPipeline(puff); pass.setBindGroup(0, g.puff); pass.draw(4, to - from, 0, from); }
    if (stiff) { pass.setPipeline(body); pass.setBindGroup(0, g.body); pass.draw(4, stiff); }
    if (bends.length) { pass.setPipeline(bent); pass.setBindGroup(0, g.bent); for (const [at, from, n] of bends) pass.draw(n, 1, from, at); }
    if (solid > pins) { pass.setPipeline(body); pass.setBindGroup(0, g.body); pass.draw(4, solid - pins, 0, pins); }
    if (embers.count) { pass.setPipeline(grain); pass.setBindGroup(0, g.grain); pass.draw(4, embers.count); }
    if (soft > behind) { pass.setPipeline(puff); pass.setBindGroup(0, g.puff); pass.draw(4, soft - behind, 0, behind); }
    if (count > solid) { pass.setPipeline(ghost); pass.setBindGroup(0, g.ghost); pass.draw(4, 1, 0, solid); }
    pass.end();
    if (image.wall > 0) for (const [pipe, bind, to] of [[mask, g.mask, targets.shadeA], [across, g.across, targets.shadeB], [down, g.down, targets.shadeA]]) {
      const soft = encoder.beginRenderPass({ colorAttachments: [{ view: to, loadOp: "clear", storeOp: "store" }] }); soft.setPipeline(pipe); soft.setBindGroup(0, bind); soft.draw(3); soft.end();
    }
    const lit = radiance.apply(encoder, { sceneView: targets.scene, dyeView: nothing, solidView: nothing, wmMediumView: targets.medium, canvasW: w, canvasH: h, solidActive: false, time, quality: image.quality,
      config: { giEnabled: true, giStrength: light.strength * image.light, giBounce: image.bounce, giEmit: 1, giDensity: 1, giSoftMatter: true, giLamps: light.lamps, giBackdrop: 1, sunX: light.x, sunY: light.y, mode: 0, obstacleShader: 0, smokeVolumetric: false } });
    if (targets.lit !== lit) { targets.lit = lit; g.end = group(end, [[0, view], [4, sampler], [5, lit], [6, targets.scene], [8, targets.shadeA], [11, targets.beams], [3, targets.field], [12, targets.fire], [13, targets.solid], [14, targets.stain], [15, smoke.views.matter], [16, levels], [18, smoke.views.light], [19, smoke.views.speed]]); }
    const last = encoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store" }], ...(timed ? { timestampWrites: { querySet: clock.set, endOfPassWriteIndex: 1 } } : {}) });
    last.setPipeline(end); last.setBindGroup(0, g.end); last.draw(3); last.end();
    if (timed) { encoder.resolveQuerySet(clock.set, 0, 2, clock.sum, 0); encoder.copyBufferToBuffer(clock.sum, 0, clock.read, 0, 16); }
    device.queue.submit([encoder.finish()]);
    if (timed) {
      clock.busy = true;
      clock.read.mapAsync(GPUMapMode.READ).then(() => { const t = new BigInt64Array(clock.read.getMappedRange()), ms = Number(t[1] - t[0]) / 1e6; clock.read.unmap(); clock.busy = false; if (ms >= 0) gpuMs = gpuMs === null ? ms : gpuMs + .1 * (ms - gpuMs); }).catch(() => {});
    }
  }
  return { resize, frame, get gpuMs() { return gpuMs; } };
}
