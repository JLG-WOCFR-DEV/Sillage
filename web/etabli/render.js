// Picture of the workbench: each body is one card that draws its outline from a distance, the water is a field of soft spots,
// and radiance.js (shared with Sillage) spreads the light of the lamps through all of it.
import { makeRadiance } from "../radiance.js";
import { MAX_BODIES } from "./world.js";
import { SPOT, SPOT_TOP, SURFACE } from "./water.js";

const CARDS = 2 * MAX_BODIES, FLOATS = 16;
const shader = /* wgsl */ `
// map: metres of the left top corner, metres seen across and down; room: pixels, floor (or 99), time. The rest are the choices of image.js:
// light: glowing objects, opacity of the bodies, shadow on the wall, detail · water: relief, clearness, reflections, exposure · tone: contrast, saturation, dark corners
struct View { map: vec4f, room: vec4f, light: vec4f, water: vec4f, tone: vec4f }
struct Card { place: vec4f, look: vec4f, tint: vec4f, state: vec4f } // x y cos sin · kind p0 p1 p2 · colour, material · glow, wet, seed + 2 × reach, mark
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> cards: array<Card>;
@group(0) @binding(2) var<storage, read> drops: array<vec2f>;
@group(0) @binding(3) var field: texture_2d<f32>;
@group(0) @binding(4) var smooth_: sampler;
@group(0) @binding(5) var lit: texture_2d<f32>;
@group(0) @binding(6) var scene: texture_2d<f32>;
@group(0) @binding(7) var medium: texture_2d<f32>;

const TAU = 6.2831853;
fn hash(p: vec2f) -> f32 { var q = fract(vec3f(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
fn noise(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2f(1.0, 0.0)), u.x), mix(hash(i + vec2f(0.0, 1.0)), hash(i + vec2f(1.0, 1.0)), u.x), u.y);
}
fn screen(p: vec2f) -> vec4f { let q = (p - view.map.xy) / view.map.zw; return vec4f(q.x * 2.0 - 1.0, 1.0 - 2.0 * q.y, 0.0, 1.0); }
fn corner(n: u32) -> vec2f { return vec2f(f32(n & 1u), f32(n >> 1u)) * 2.0 - 1.0; }

// ---- Water: soft spots that add up.
struct Spot { @builtin(position) pos: vec4f, @location(0) at: vec2f }
@vertex fn vsSpot(@builtin(vertex_index) n: u32, @builtin(instance_index) i: u32) -> Spot {
  let c = corner(n); return Spot(screen(drops[i] + c * ${SPOT.toFixed(4)}), c);
}
@fragment fn fsSpot(s: Spot) -> @location(0) vec4f { let w = max(1.0 - dot(s.at, s.at), 0.0); return vec4f(w * w * ${SPOT_TOP}); }

// ---- Bodies.
struct Body { @builtin(position) pos: vec4f, @location(0) at: vec2f, @location(1) @interpolate(flat) i: u32 }
@vertex fn vsBody(@builtin(vertex_index) n: u32, @builtin(instance_index) i: u32) -> Body {
  let c = cards[i]; let q = corner(n) * (floor(c.state.z) * 0.01 + 0.06);
  return Body(screen(c.place.xy + vec2f(q.x * c.place.z - q.y * c.place.w, q.x * c.place.w + q.y * c.place.z)), q, i);
}
fn sector(p: vec2f, n: f32, shift: f32) -> vec2f { let part = TAU / n; let a = (fract(atan2(p.y, p.x) / part + shift) - 0.5) * part; return length(p) * vec2f(cos(a), sin(a)); }
// x: distance to the outline (negative inside), y: distance to a hollow part drawn darker.
fn distanceTo(p: vec2f, look: vec4f) -> vec2f {
  let r = length(p);
  switch u32(look.x) {
    case 0u: { let q = abs(p) - look.yz; return vec2f(length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0), 9.0); }
    case 1u: { return vec2f(r - look.y, 9.0); }
    case 2u: { return vec2f(sector(p, look.z, 0.0).x - look.y * cos(0.5 * TAU / look.z), 9.0); }
    case 3u: {
      var q = sector(p, 5.0, 0.5); q.y = abs(q.y);
      let dent = look.z * vec2f(cos(TAU / 10.0), sin(TAU / 10.0)); let e = dent - vec2f(look.y, 0.0);
      return vec2f(dot(q - vec2f(look.y, 0.0), normalize(vec2f(e.y, -e.x))), 9.0);
    }
    case 4u: { return vec2f(abs(r - 0.5 * (look.y + look.z)) - 0.5 * (look.y - look.z), 9.0); }
    case 5u: { let q = sector(p, look.z, 0.5); return vec2f(min(r - 0.16 * look.y, max(abs(q.y) - look.w, q.x - look.y)), 9.0); }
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
    case 8u: { return tint * (0.62 + 0.62 * hash(vec2f(seed, 7.0))); }
    default: { return tint; }
  }
}
// Strength and sharpness of the reflection of the workshop light.
fn gloss(kind: u32) -> vec2f {
  switch kind { case 0u: { return vec2f(0.34, 26.0); } case 1u: { return vec2f(0.07, 14.0); } case 2u: { return vec2f(0.42, 48.0); } case 3u: { return vec2f(0.80, 60.0); } case 4u: { return vec2f(0.55, 70.0); } case 5u: { return vec2f(0.10, 12.0); } default: { return vec2f(0.02, 8.0); } }
}
struct Two { @location(0) scene: vec4f, @location(1) medium: vec4f }
@fragment fn fsBody(b: Body) -> Two {
  let c = cards[b.i]; let pixel = view.map.w / view.room.y; let far = distanceTo(b.at, c.look); let d = far.x;
  let slope = vec2f(dpdx(d), dpdy(d)) / pixel; // towards the outside, in the scene
  let mark = u32(c.state.w); let outline = select(0.0, 0.035, mark == 1u);
  if (d > pixel + outline) { discard; }
  let cover = clamp(0.5 - d / pixel, 0.0, 1.0);
  let kind = u32(c.tint.w); let glow = c.state.x; let wet = c.state.y; let seed = fract(c.state.z);
  let turned = vec2f(b.at.x * c.place.z - b.at.y * c.place.w, b.at.x * c.place.w + b.at.y * c.place.z);
  var color = mix(c.tint.rgb, matter(kind, b.at, c.place.xy + turned, c.look, c.tint.rgb, seed), view.light.w);
  // Water darkens what drinks it.
  color = mix(color, color * color * 0.85, 0.75 * wet);
  // The workshop light comes from the top left: it catches rounded edges, grain and joints.
  let e = max(pixel, 0.004); let h = height(kind, b.at, c.look, seed);
  let dh = vec2f(height(kind, b.at + vec2f(e, 0.0), c.look, seed) - h, height(kind, b.at + vec2f(0.0, e), c.look, seed) - h) / e * view.light.w;
  let round_ = clamp(1.0 + d / select(0.045, 0.026, kind == 6u || kind == 7u), 0.0, 1.0);
  let n = normalize(vec3f((slope * round_ * round_ * 1.1 - vec2f(dh.x * c.place.z - dh.y * c.place.w, dh.x * c.place.w + dh.y * c.place.z)) * view.water.x, 1.0));
  let sun = vec3f(-0.38, -0.62, 0.686); let g = gloss(kind);
  let hit = g.x * pow(max(dot(n, normalize(sun + vec3f(0.0, 0.0, 1.0))), 0.0), g.y) * min(view.water.x, 1.0);
  color = color * clamp(dot(n, sun) / sun.z, 0.30, 1.75) + hit * (1.0 + wet);
  var alpha = cover; var dim = max(6.0 * pow(view.light.y, 2.5), 0.02); var emit = c.tint.rgb * glow * view.light.x;
  if (kind == 3u && glow <= 0.0) { // glass: a clear body with a bright edge, and two streaks of light
    let edge = smoothstep(0.045, 0.0, -d); let streak = smoothstep(0.80, 0.92, sin((turned.x + turned.y) * 9.0 + seed * 6.0)) * 0.22 * view.light.w;
    color = mix(c.tint.rgb * 0.75 + streak, vec3f(0.92, 0.98, 1.0), edge) + hit; alpha *= mix(0.30 + streak, 0.95, edge); dim = 0.12;
  }
  if (far.y < 0.0 && glow <= 0.0) { let deep = smoothstep(0.0, 0.05, -far.y); color *= mix(1.0, 0.16, deep); dim = mix(dim, 0.5, deep); }
  if (glow > 0.0) { color = mix(c.tint.rgb, vec3f(1.0), 0.45 + 0.35 * smoothstep(0.0, 0.14, -d)); emit *= select(1.0, 0.45, far.y < 0.0); }
  if (mark == 2u) { return Two(vec4f(mix(color, vec3f(1.0), 0.15), 0.5 * alpha), vec4f(0.0)); }
  if (outline > 0.0) { let line = clamp((outline - d) / pixel, 0.0, 1.0); color = mix(vec3f(1.0, 0.95, 0.66), color, cover); alpha = max(alpha, line); }
  return Two(vec4f(color, alpha), vec4f(emit, dim) * cover);
}

// ---- Behind the bodies: the floor, and the water.
struct Full { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vsFull(@builtin(vertex_index) n: u32) -> Full { let p = vec2f(f32((n << 1u) & 2u), f32(n & 2u)); return Full(vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), p); }
@fragment fn fsBack(s: Full) -> Two {
  let p = view.map.xy + s.uv * view.map.zw;
  if (p.y > view.room.z) { return Two(vec4f(vec3f(0.40, 0.41, 0.44) * (0.8 + 0.25 * noise(p * vec2f(5.0, 40.0))), 1.0), vec4f(0.0, 0.0, 0.0, 6.0)); }
  let f = textureSampleLevel(field, smooth_, s.uv, 0.0).r; let cover = smoothstep(${SURFACE - .06}, ${SURFACE + .06}, f);
  if (cover <= 0.0) { discard; }
  // Pale skin, brighter where it faces the sky, over a deep body where light dances under the surface.
  let px = 1.5 / vec2f(textureDimensions(field)); let up = textureSampleLevel(field, smooth_, s.uv + vec2f(0.0, px.y), 0.0).r - textureSampleLevel(field, smooth_, s.uv - vec2f(0.0, px.y), 0.0).r;
  let side = textureSampleLevel(field, smooth_, s.uv + vec2f(px.x, 0.0), 0.0).r - textureSampleLevel(field, smooth_, s.uv - vec2f(px.x, 0.0), 0.0).r;
  let sky = clamp(up / max(length(vec2f(up, side)), 1e-4), 0.0, 1.0); let skin = 1.0 - smoothstep(0.50, 0.95, f);
  let t = view.room.w * 0.5; let slant = vec2f(p.x + 0.35 * p.y, 0.22 * p.y); let web = noise(slant * 2.2 + vec2f(t, 0.0)) * noise(slant * 3.7 + vec2f(9.0 - t, 4.0));
  var color = mix(vec3f(0.08, 0.36, 0.60), vec3f(0.62, 0.90, 0.97), skin * (0.45 + 0.55 * sky));
  color += (vec3f(0.10, 0.20, 0.22) * web + vec3f(0.30, 0.28, 0.24) * skin * sky) * view.water.z;
  return Two(vec4f(color, mix(0.97, 0.45, view.water.y) * cover), vec4f(0.0, 0.0, 0.0, mix(0.044, 0.008, view.water.y) * cover));
}
// Shadow of the bodies on the wall behind them, down and to the right.
fn onWall(uv: vec2f) -> f32 {
  var sum = 0.0;
  for (var i = 0; i < 25; i++) {
    let o = (vec2f(f32(i % 5), f32(i / 5)) - 2.0) * 0.036; let q = uv + (o - vec2f(0.10, 0.15)) / view.map.zw;
    let glows = textureSampleLevel(medium, smooth_, q, 0.0).rgb;
    sum += smoothstep(0.93, 1.0, textureSampleLevel(scene, smooth_, q, 0.0).a) * step(max(glows.r, max(glows.g, glows.b)), 0.2) * exp(-90.0 * dot(o, o));
  }
  return sum / 16.3;
}
@fragment fn fsEnd(s: Full) -> @location(0) vec4f {
  var c = textureLoad(lit, vec2u(s.pos.xy), 0).rgb;
  if (view.light.z > 0.0) { let bare = 1.0 - textureLoad(scene, vec2u(s.pos.xy), 0).a; if (bare > 0.0) { c *= 1.0 - 0.62 * view.light.z * bare * min(onWall(s.uv), 1.0); } }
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
  const two = [{ format: "rgba16float", blend: over }, { format: "rgba16float" }];
  // The ghost of the shape about to be placed gives no light and casts no shadow.
  const [spots, back, body, ghost, end, radiance] = await Promise.all([
    pipeline("vsSpot", "fsSpot", [{ format: "r16float", blend: plus }]), pipeline("vsFull", "fsBack", two, "triangle-list"), pipeline("vsBody", "fsBody", two),
    pipeline("vsBody", "fsBody", [two[0], { format: "rgba16float", writeMask: 0 }]), pipeline("vsFull", "fsEnd", [{ format }], "triangle-list"), makeRadiance(device)
  ]);
  const buffer = (size, usage) => device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST });
  const view = buffer(80, GPUBufferUsage.UNIFORM), cards = buffer(CARDS * FLOATS * 4, GPUBufferUsage.STORAGE), drops = buffer(5000 * 8, GPUBufferUsage.STORAGE);
  const viewData = new Float32Array(20), cardData = new Float32Array(CARDS * FLOATS), dropData = new Float32Array(5000 * 2);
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
    const scene = texture(w, h, "rgba16float"), medium = texture(w, h, "rgba16float"), field = texture(Math.ceil(w / 2), Math.ceil(h / 2), "r16float");
    targets = { w, h, scene, medium, field, views: [scene, medium, field], groups: { spots: group(spots, [[0, view], [2, drops]]), back: group(back, [[0, view], [3, field], [4, sampler]]), body: group(body, [[0, view], [1, cards]]), ghost: group(ghost, [[0, view], [1, cards]]), end: null }, lit: null };
  }
  function card(x, y, cos, sin, look, reach, color, kind, glow = 0, wet = 0, seed = 0, mark = 0) {
    if (count >= CARDS) return;
    cardData.set([x, y, cos, sin, look[0], look[1], look[2], look[3], color[0], color[1], color[2], kind, glow, wet, Math.ceil(reach * 100) + Math.min(seed, .99), mark], FLOATS * count++);
  }
  // `eye`: metres of the left top corner and metres per pixel. `ahead`: seconds since the last step, so that motion stays even on any screen.
  function frame(world, { eye, light, ghostOf = null, marked = null, ahead = 0, image, time = 0 }) {
    const { w, h } = targets;
    viewData.set([eye.x, eye.y, w * eye.scale, h * eye.scale, w, h, world.floor ? 9.88 : 99, time,
      image.lamps, image.shadow, image.wall, image.detail, image.relief, image.clear, image.shine, image.exposure, image.contrast, image.colour, image.corners, 0]);
    device.queue.writeBuffer(view, 0, viewData);
    count = 0;
    for (const b of world.bodies) {
      const turn = b.spin * ahead, cos = b.cos - b.sin * turn, sin = b.sin + b.cos * turn;
      card(b.x + b.vx * ahead, b.y + b.vy * ahead, cos, sin, b.look, b.reach, b.color, b.kind, b.glow, b.wet, b.seed, b === marked ? 1 : 0);
    }
    for (const l of world.links) if (!l.b && l.a.look[0] > 3) card(l.a.x, l.a.y, l.a.cos, l.a.sin, l.speed ? [2, .13, 6, 0] : [1, .09, 0, 0], .13, l.speed ? [.96, .72, .30] : [.75, .78, .82], 0);
    const solid = count;
    if (ghostOf) card(ghostOf.x, ghostOf.y, Math.cos(ghostOf.angle), Math.sin(ghostOf.angle), ghostOf.look, ghostOf.reach, ghostOf.color, ghostOf.kind, ghostOf.glow, 0, .3, 2);
    device.queue.writeBuffer(cards, 0, cardData, 0, count * FLOATS);
    const water = world.water, n = water.count;
    for (let i = 0; i < n; i++) { dropData[2 * i] = water.x[i] + water.vx[i] * ahead; dropData[2 * i + 1] = water.y[i] + water.vy[i] * ahead + water.lift(i); }
    if (n) device.queue.writeBuffer(drops, 0, dropData, 0, 2 * n);

    const encoder = device.createCommandEncoder(), g = targets.groups, timed = clock && !clock.busy;
    const wet = encoder.beginRenderPass({ colorAttachments: [{ view: targets.field, loadOp: "clear", storeOp: "store" }], ...(timed ? { timestampWrites: { querySet: clock.set, beginningOfPassWriteIndex: 0 } } : {}) });
    if (n) { wet.setPipeline(spots); wet.setBindGroup(0, g.spots); wet.draw(4, n); }
    wet.end();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: targets.scene, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }, { view: targets.medium, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }] });
    pass.setPipeline(back); pass.setBindGroup(0, g.back); pass.draw(3);
    if (solid) { pass.setPipeline(body); pass.setBindGroup(0, g.body); pass.draw(4, solid); }
    if (count > solid) { pass.setPipeline(ghost); pass.setBindGroup(0, g.ghost); pass.draw(4, 1, 0, solid); }
    pass.end();
    const lit = radiance.apply(encoder, { sceneView: targets.scene, dyeView: nothing, solidView: nothing, wmMediumView: targets.medium, canvasW: w, canvasH: h, solidActive: false, time, quality: image.quality,
      config: { giEnabled: true, giStrength: light.strength * image.light, giBounce: image.bounce, giEmit: 1, giDensity: 1, giLamps: light.lamps, giBackdrop: 1, sunX: light.x, sunY: light.y, mode: 0, obstacleShader: 0, smokeVolumetric: false } });
    if (targets.lit !== lit) { targets.lit = lit; g.end = group(end, [[0, view], [4, sampler], [5, lit], [6, targets.scene], [7, targets.medium]]); }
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
