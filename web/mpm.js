// 2D Free-Surface MLS-MPM Physics Engine (Hu et al. 2018) in pure WGSL WebGPU.
// Supports 6 unified constitutive & multiphase models:
//   0 = Eau libre (Tait EOS + shear viscosity + 2.5D free-surface liquid shading & foam)
//   1 = Gelée élastique (Corotated / Neo-Hookean elasticity via exact 2x2 analytic SVD; each body has its own grid and map)
//   2 = Sable granulaire (Drucker-Prager plasticity, Klar et al. 2016; friction and wetness are settings)
//   3 = Neige / Mousse (Stomakhin et al. 2013 singular-value clamping + exp hardening)
//   4 = Barrage bicolore (Two-phase Dam Break, up to 500k)
//   5 = Rayleigh-Taylor (Multi-density two-fluid instability, up to 500k)
//   Both two-phase models draw a continuous surface ("Continu") or their particles ("Grains").
// Strictly lazy-allocated: zero GPU memory and zero dispatches when !config.mpmEnabled.

import { bifluidRadiusPx } from "./contracts.js";

export const maxMpmParticles = 524288;

// From this many particles on, the P2G sums by sorted tile (see p2gTiled).
const TILED_MIN = 65536;

// Size of the surface map. The two-phase models follow their particle count: about 2.4 particles per cell
// where the tank is full, so that the surface has no holes.
function splatSize(isBi, matId, count, glass) {
  if (!isBi) return matId === 0 && count >= 131072 && !glass ? [448, 280] : [320, 200]; // finer jets and drops
  const w = 16 * Math.round(Math.sqrt(1.6 * count / (2.4 * (glass ? .2 : BIFLUID_FILL[matId - 4]))) / 16);
  const width = Math.min(640, Math.max(160, w));
  return [width, width / 1.6];
}
const BIFLUID_FILL = [.41, .82]; // share of the tank filled at the start
// The same, exactly as seedParticles fills it: a density of 1 on the map is the density at the start.
const seededFill = (matId, dx, visibleTop) =>
  (matId === 4 ? .86 - 2.3 * dx : 1.6 - 4.6 * dx) * ((1 - visibleTop) * (matId === 4 ? .76 : .82) - 2.3 * dx) / 1.6;

// The jelly: ball, block, ring, small ball and bar. Each one moves on its own grid, or they would stick together.
const JELLY_AREAS = [Math.PI * .17 ** 2, .30 * .30, Math.PI * (.0361 - .0081), Math.PI * .115 ** 2, .44 * .12];
const JELLY_BODIES = JELLY_AREAS.length, JELLY_AREA = JELLY_AREAS.reduce((a, b) => a + b);
// Share of the particles up to and including each body.
const jellyShares = JELLY_AREAS.map((_, i) => JELLY_AREAS.slice(0, i + 1).reduce((a, b) => a + b) / JELLY_AREA);
const JELLY_STIFFNESS = 2.3; // softer, the ring falls flat and its hole closes for good
const JELLY_HARDENING = "4.0";
const JELLY_GRIP = .3; // friction between two bodies

// Area that seedParticles gives to the water, the jelly and the sand.
const seededArea = (matId, visibleTop, castle) => matId === 1 ? JELLY_AREA * (visibleTop > .01 ? .92 - visibleTop : 1) ** 2 :
  (matId === 0 ? .58 * .64 + Math.PI * .14 * .14 * 1.15 * .85 : castle ? CASTLE_AREA : .92 * .5) * (visibleTop > .01 ? 1 - visibleTop - (castle ? 0 : .08) : 1);
const KEEP_VOLUME_RATE = 5; // per second

// The brick wall (sand with bricks and mortar): left edge, width and height; radius of the ball, place it waits at.
const WALL = { left: .66, wide: .52, high: .66 }, BALL = { radius: .075, x: .17, y: .40 };
const WALL_STIFFNESS = 8; // sand has 1.45
const WALL_HOLD = 1.1;    // stretch that breaks a brick, for a stiffness of 1
const WALL_WAIT = .9;     // seconds before the ball flies
const WALL_GATHER = 2.2;  // seconds the bricks take to fly back
const DUST_SIZE = [256, 160];
const BALL_AREA = Math.PI * BALL.radius ** 2, wallArea = visibleTop => WALL.wide * WALL.high * (1 - visibleTop) + BALL_AREA;

// The avalanche: snow on a rock slope, a blanket on the floor and a snowman.
const SNOWMAN = [[.070, .068], [.052, .166], [.036, .236]]; // radius and height of each ball
const SNOWMAN_X = 1.26;
const SNOW_STIFFNESS = 2.4; // sand has 1.45
const SNOW_HOLD = .16;      // stretch that tears fresh snow, for a stiffness of 1
const SNOW_WAIT = 1.4;      // seconds before the slope lets the snow go
const manArea = SNOWMAN.reduce((sum, [radius]) => sum + Math.PI * radius * radius, 0);
// Thickness of the snow at x (snowDepth in the shader repeats it), from SNOW_LEFT to SNOW_RIGHT.
const SNOW_LEFT = .02, SNOW_RIGHT = 1.585;
const snowDepth = x => {
  const step = (a, b) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  return .19 * (.25 + .75 * step(.02, .16)) * (1 - step(.52, .84)) + .045 * step(.70, .86);
};
const blanketArea = Array.from({ length: 64 }, (_, i) => snowDepth(SNOW_LEFT + (i + .5) / 64 * (SNOW_RIGHT - SNOW_LEFT))).reduce((a, b) => a + b) * (SNOW_RIGHT - SNOW_LEFT) / 64;
const snowArea = visibleTop => blanketArea * (1 - visibleTop) + manArea;

const WET_HOLD = .3; // stretch that tears the wettest sand apart, for a stiffness of 1

// Wet sand starts as a castle. Left half, as columns: left edge, width, bottom and top above the floor.
const CASTLE_HALF = [
  [.24, .04, 0, .44], [.28, .04, 0, .40], [.32, .04, 0, .44], [.36, .04, 0, .40], [.40, .04, 0, .44],
  [.44, .05, 0, .21], [.49, .04, 0, .25], [.53, .05, 0, .21], [.58, .04, 0, .25], [.62, .03, 0, .21],
  [.65, .04, 0, .60], [.69, .04, 0, .56], [.73, .03, .12, .60], [.76, .02, .155, .60], [.78, .02, .17, .56]
];
const CASTLE = [...CASTLE_HALF, ...CASTLE_HALF.map(([x, w, low, high]) => [1.6 - x - w, w, low, high])];
const CASTLE_AREA = CASTLE.reduce((sum, [, w, low, high]) => sum + w * (high - low), 0);
// What seedParticles reads: the same, with the share of the grains up to and including each column.
const castleColumns = CASTLE.map((_, i) => {
  const [x, w, low, high] = CASTLE[i], share = CASTLE.slice(0, i + 1).reduce((sum, [, w, low, high]) => sum + w * (high - low), 0) / CASTLE_AREA;
  return `vec4f(${x.toFixed(4)}, ${low.toFixed(4)}, ${high.toFixed(4)}, ${share.toFixed(6)})`;
}).join(", ");

// The hourglass, for the window it is seen through: half width of a chamber, of the neck, half height.
// glassWidth and the filled area repeat the shader's.
// Part that is filled at the start, from the neck (0) to the end of the chambers (-1 above, 1 below): sand and water
// wait in the upper chamber, two liquids take nearly everything.
const GLASS_PRESS = 1.2; // two liquids are a little packed, so that no air stays in the glass
const glassFill = isBi => isBi ? [-.98, .98] : [-.74, 0];
function glassShape(aspect, visibleTop, dx, isBi) {
  const height = (1 - visibleTop) / 2 - .055;
  // Two liquids have to pass each other in the neck.
  return [Math.min(.30, height * .67, .8 * Math.min(1, aspect / 1.6) - .05), Math.max(isBi ? .035 : .012, 2.6 * dx), height];
}
function glassArea([wide, neck, height], [top, bottom]) {
  let sum = 0;
  for (let i = 0; i < 128; i++) {
    const t = Math.abs(top + (i + .5) / 128 * (bottom - top)), x = Math.min(1, t / .75), shoulder = Math.max(0, t - .75) / .33;
    sum += neck + (wide - neck) * x * x * (3 - 2 * x) * Math.sqrt(1 - shoulder * shoulder) - .009;
  }
  return 2 * height * (bottom - top) * sum / 128;
}

// Square of the speed of sound for a stiffness of 1, with the safety margin of each material. A stiffer matter takes
// more substeps.
const STIFFNESS_SPEED = [.72 * 4.2, 2 * JELLY_STIFFNESS / .68, 1.45 / .72, SNOW_STIFFNESS / .72, .467 * 7, .467 * 7];
const BORDER_ROUNDS = 3; // smoothing of the border between the two liquids

const QUALITY_TIERS = {
  eco: { gridW: 160, gridH: 100, defaultCount: 32768, maxCount: 32768, substeps: 4 },
  standard: { gridW: 256, gridH: 160, defaultCount: 65536, maxCount: maxMpmParticles, substeps: 6 },
  ultra: { gridW: 320, gridH: 200, defaultCount: 131072, maxCount: maxMpmParticles, substeps: 6 }
};

// Slow rocking of the tank, per material: widest angle (radians) and speed (radians per second).
// Water sways near its own rhythm, sand goes past its 30 degree slope.
const SWAY = [[.10, 1.75], [.42, .9], [.72, .55], [.60, .6], [.09, 1.35], [.05, 1]];

// The tank turns over like an hourglass every "every" seconds (0 = never). Angle of the picture, and
// number of turns done. Both depend on the time alone, so exports and kept instants repeat them.
const TURN_SECONDS = 2.6;
const LAYER_SECONDS = .6; // before the slope is steep enough for the sand to slide
function turnOver(time, every) {
  if (!(every > 0)) return { angle: 0, done: 0 };
  const done = Math.max(0, Math.floor((time - TURN_SECONDS) / every));
  const x = Math.min(1, Math.max(0, (time - (done + 1) * every) / TURN_SECONDS));
  return { angle: Math.PI * x * x * (3 - 2 * x), done };
}

const DEFAULT_PALETTE = new Float32Array([
  0.04, 0.24, 0.42, 0.0,
  0.07, 0.48, 0.66, 0.0,
  0.16, 0.74, 0.84, 0.0,
  0.52, 0.89, 0.94, 0.0,
  0.96, 0.78, 0.42, 0.0,
  0.92, 0.46, 0.26, 0.0,
  0.64, 0.24, 0.46, 0.0,
  0.16, 0.14, 0.36, 0.0
]);

const mpmShaderCode = /* wgsl */ `
struct MpmParams {
  // dtSub, simTime, particleCount, initFrom
  simCfg: vec4f,
  // gridW, gridH, dx, invDx
  gridCfg: vec4f,
  // matId (0..3), gravityY, stiffnessScale, strokeCount
  physCfg: vec4f,
  // canvasW, canvasH, brushRadius, brushForce
  viewCfg: vec4f,
  // tunnel (0/1), solidEnabled (0/1), inflow, phaseShift
  boundsCfg: vec4f,
  // sunX, sunY, dropStart, dropCount
  dropCfg: vec4f,
  // dropX (phys), dropY (phys), dropSeed, matSwitchOnly
  dropBox: vec4f,
  // splatW, splatH, grainRadiusPx, saturation
  renderCfg: vec4f,
  // exposure, windCoupling, opacity, c2Cap
  optCfg: vec4f,
  colors: array<vec4f, 8>,
  // sideways part of the gravity (0 = level), two-phase colours (0..3), particles per full map cell,
  // surface tension times the duration of the frame
  tiltCfg: vec4f,
  // picture of the turning tank: cosine, sine, distance (1 = fills the picture), middle height
  turnCfg: vec4f,
  // new layers of the sand (share of the grains that have theirs, number of the turn), then for water and sand:
  // particles per cell at the start, and how fast packed matter pushes back (share per substep)
  layerCfg: vec4f,
  // hourglass: half width of a chamber, half width of the neck, half height (0 = plain tank); wetness of the sand
  glassCfg: vec4f,
  // part of it that is filled at the start, from -1 (top) to 1 (bottom); without glass: 1 = sand castle, 2 = brick wall, 3 = snow slope; sand: friction (Drucker-Prager cone),
  // stretch that tears it apart
  fillCfg: vec4f,
  // brick wall: share of the grains in the ball, action (1 hold the ball, 2 throw it, 3 gather the bricks, 4 build),
  // progress of the gathering before and after this image
  wallCfg: vec4f,
  // where the ball goes (0..1.6, 0..1), and whether it does; dust
  aimCfg: vec4f,
  // shadows between the grains: strength (0 = none); grip of the rock on the snow; number of grids and maps, one per body
  shadeCfg: vec4f,
  // water: tiled wall behind it (0 = none)
  roomCfg: vec4f,
}

struct MpmParticle {
  pos: vec2f,
  vel: vec2f,
  c0: vec2f,
  c1: vec2f,
  f0: vec2f,
  f1: vec2f,
  jp: f32,
  dust: f32, // raised since the last image
  huePhase: f32,
  mass: f32,
}

struct Stroke {
  seg: vec4f,
  force: vec4f,
  style: vec4f,
  tint: vec4f,
}

struct Svd2 {
  u0: vec2f,
  u1: vec2f,
  v0: vec2f,
  v1: vec2f,
  s: vec2f,
}

const ASPECT_VEC: vec2f = vec2f(1.6, 1.0);
const INV_ASPECT_VEC: vec2f = vec2f(0.625, 1.0);
const FP_SCALE: f32 = 65536.0;
const BALL_MASS: f32 = 3.0;
const INV_FP_SCALE: f32 = 1.0 / 65536.0;
const SPLAT_SCALE: f32 = 1024.0;
const INV_SPLAT_SCALE: f32 = 1.0 / 1024.0;

@group(0) @binding(0) var<uniform> cfg: MpmParams;
@group(0) @binding(1) var<storage, read_write> particlesRW: array<MpmParticle>;
@group(0) @binding(2) var<storage, read> particlesRO: array<MpmParticle>;
@group(0) @binding(3) var<storage, read_write> gridAtomic: array<atomic<i32>>;
@group(0) @binding(4) var<storage, read_write> gridVelRW: array<vec4f>;
@group(0) @binding(5) var<storage, read> gridVelRO: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> splatAtomic: array<atomic<i32>>;
@group(0) @binding(7) var surfaceSrcTex: texture_2d<f32>;
@group(0) @binding(8) var surfaceDstTex: texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var velocityTex: texture_2d<f32>;
@group(0) @binding(10) var solidTex: texture_2d<f32>;
@group(0) @binding(11) var<storage, read> strokesBuf: array<Stroke>;
@group(0) @binding(12) var linSampler: sampler;
@group(0) @binding(13) var<storage, read_write> tileAtomic: array<atomic<u32>>;
@group(0) @binding(14) var<storage, read_write> orderRW: array<u32>;
@group(0) @binding(15) var<storage, read> orderRO: array<u32>;
@group(0) @binding(16) var shareTex: texture_2d<f32>;
@group(0) @binding(17) var heightTex: texture_2d<f32>; // top of the grains, in pixels of the picture

fn hashU32(seedIn: u32) -> f32 {
  var x = seedIn;
  x = (x ^ (x >> 16u)) * 0x7feb352du;
  x = (x ^ (x >> 15u)) * 0x846ca68bu;
  return f32(x ^ (x >> 16u)) / 4294967296.0;
}

fn finiteF32(v: f32, fallback: f32) -> f32 {
  let ok = (v == v) && (abs(v) < 1e6);
  return select(fallback, v, ok);
}

fn finiteVec2(v: vec2f, fallback: vec2f) -> vec2f {
  return vec2f(finiteF32(v.x, fallback.x), finiteF32(v.y, fallback.y));
}

fn samplePalette(uRaw: f32) -> vec3f {
  let u = fract(uRaw) * 8.0;
  let idx = u32(u) & 7u;
  let nextIdx = (idx + 1u) & 7u;
  return mix(cfg.colors[idx].rgb, cfg.colors[nextIdx].rgb, fract(u));
}

fn sampleSolidUv(uv: vec2f) -> vec4f {
  return textureSampleLevel(solidTex, linSampler, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0);
}

// How hard the two liquids resist being pressed.
fn liquidBulk() -> f32 { return max(min(0.467 * clamp(cfg.physCfg.z, 0.25, 3.0), cfg.optCfg.w / 7.0), 0.1); }

fn isWall() -> bool { return cfg.fillCfg.x > 1.5 && cfg.fillCfg.x < 2.5; }
fn isJelly() -> bool { return cfg.shadeCfg.z > 1.5; }
fn isSnow() -> bool { return cfg.fillCfg.x > 2.5; }
// Body of a particle of jelly. The grids and the maps of the bodies are stacked, one under the other.
fn bodyOf(i: u32) -> i32 {
  if (cfg.shadeCfg.z < 1.5) { return 0; }
  let ends = array<f32, ${JELLY_BODIES}>(${jellyShares.map(share => share.toFixed(6)).join(", ")});
  let part = f32(i) / cfg.simCfg.z;
  var body = 0;
  while (body < ${JELLY_BODIES - 1} && part >= ends[body]) { body++; }
  return body;
}
fn isBall(i: u32) -> bool { return isWall() && f32(i) < cfg.wallCfg.x * cfg.simCfg.z; }

// Where a grain of the ball lies from its middle.
fn ballOffset(i: u32) -> vec2f {
  let angle = f32(i * 3242174889u) / 4294967296.0 * 6.2831853;
  return ${BALL.radius} * sqrt((f32(i) + 0.5) / (cfg.wallCfg.x * cfg.simCfg.z)) * vec2f(cos(angle), sin(angle));
}

// Place of a grain in the wall that has just been built, then its colour (-1 mortar, 0..1 brick, 2 ball) and its strength.
fn wallHome(i: u32) -> vec4f {
  let floorY = 1.0 - 2.05 * cfg.gridCfg.z;
  let tall = 1.0 - clamp(cfg.dropBox.w, 0.0, 0.55); // wide windows cut the top of the tank
  if (isBall(i)) { return vec4f(vec2f(${BALL.x}, floorY - ${BALL.y} * tall) + ballOffset(i), 2.0, 1.0); }
  let q = vec2f(f32(i * 3242174889u), f32(i * 2447445414u)) / 4294967296.0 * vec2f(${WALL.wide}, ${WALL.high} * tall);
  let brick = vec2f(0.104, 0.047);
  let row = floor(q.y / brick.y);
  let along = q.x / brick.x + 0.5 * (row % 2.0);
  let edge = min(min(fract(along), 1.0 - fract(along)) * brick.x, min(fract(q.y / brick.y), 1.0 - fract(q.y / brick.y)) * brick.y);
  let mortar = edge < 0.0045;
  let tone = hashU32(u32(row) * 97u + u32(floor(along)) * 13u + 5u);
  return vec4f(${WALL.left} + q.x, floorY - q.y, select(tone, -1.0, mortar), select(1.0, 0.22, mortar));
}

// The rock under the snow: height of its surface, below the floor on the right.
fn rockHeight(x: f32) -> f32 {
  let t = max(1.0 - x, 0.0);
  let bumps = (0.012 * sin(x * 23.0) + 0.007 * sin(x * 51.0 + 1.0)) * smoothstep(0.0, 0.3, t);
  return (0.69 * pow(t, 1.5) + bumps) * (1.0 - clamp(cfg.dropBox.w, 0.0, 0.55)) - 0.03;
}
fn rockSlope(x: f32) -> f32 { return (rockHeight(x + 0.004) - rockHeight(x - 0.004)) / 0.008; }
fn rockDistance(p: vec2f) -> f32 {
  let slope = rockSlope(p.x);
  return (1.0 - rockHeight(p.x) - p.y) / sqrt(1.0 + slope * slope);
}

fn snowDepth(x: f32) -> f32 {
  return 0.19 * (0.25 + 0.75 * smoothstep(0.02, 0.16, x)) * (1.0 - smoothstep(0.52, 0.84, x)) + 0.045 * smoothstep(0.70, 0.86, x);
}

// Place of a grain on the snowy slope, then its colour (0..1 snow, -1 carrot, -2 coal, -3 scarf) and its strength.
fn snowHome(i: u32) -> vec4f {
  let floorY = 1.0 - 2.05 * cfg.gridCfg.z;
  let tall = 1.0 - clamp(cfg.dropBox.w, 0.0, 0.55);
  let u = vec2f(f32(i * 3242174889u), f32(i * 2447445414u)) / 4294967296.0;
  let blanket = ${blanketArea.toFixed(6)} * tall;
  var at = (f32(i) + 0.5) / cfg.simCfg.z * (blanket + ${manArea.toFixed(6)});
  let tone = 0.25 + 0.5 * hashU32(i * 91u + 3u);
  if (at < blanket) {
    let wide = ${(SNOW_RIGHT - SNOW_LEFT).toFixed(4)} / 64.0;
    var left = u.x * ${blanketArea.toFixed(6)};
    var x = ${SNOW_LEFT};
    for (var k = 0; k < 64; k++) {
      let column = snowDepth(x + 0.5 * wide) * wide;
      if (left <= column || k == 63) { x += min(left / column, 1.0) * wide; break; }
      left -= column;
      x += wide;
    }
    let slope = rockSlope(x);
    let ground = max(1.0 - floorY, rockHeight(x) + 0.0095 * sqrt(1.0 + slope * slope));
    let up = u.y * snowDepth(x) * tall;
    // Weak lines cut the slope into blocks, across it and halfway up.
    let row = step(0.085, up + 0.012 * sin(x * 31.0));
    let along = (x + up * 0.7) / 0.095 + 0.5 * row;
    let cell = floor(along);
    let cut = min(abs(fract(along) - 0.25 - 0.5 * hashU32(u32(cell + 50.0) * 7u + u32(row))) * 0.095, abs(up + 0.012 * sin(x * 31.0) - 0.085));
    return vec4f(x, 1.0 - ground - up, tone, select(0.5, select(1.15, 0.2, cut < 0.0045), x < 0.8));
  }
  at -= blanket;
  let balls = array<vec2f, 3>(${SNOWMAN.map(([radius, up]) => "vec2f(" + radius + ", " + up + ")")});
  var b = 0u;
  while (b < 2u && at > 3.14159265 * balls[b].x * balls[b].x) { at -= 3.14159265 * balls[b].x * balls[b].x; b++; }
  let q = balls[b].x * sqrt(u.y) * vec2f(cos(u.x * 6.2831853), sin(u.x * 6.2831853));
  var colour = tone;
  if (b == 2u) {
    if (length(vec2f(abs(q.x + 0.004) - 0.013, q.y + 0.011)) < 0.0055) { colour = -2.0; }
    if (q.x < 0.0 && q.x > -0.032 && abs(q.y - 0.003) < 0.0065 * (1.0 + q.x / 0.032)) { colour = -1.0; }
    if (q.y > 0.021) { colour = -3.0; }
  }
  if (b == 1u && (abs(q.x) < 0.005 && abs(abs(q.y - 0.004) - 0.014) < 0.005)) { colour = -2.0; }
  if (b == 1u && q.y < -0.040) { colour = -3.0; }
  return vec4f(${SNOWMAN_X} + q.x, floorY - balls[b].y + q.y, colour, 1.8);
}

// The hourglass. t = 0 at the neck, 1 at the end of a chamber.
fn isHourglass() -> bool { return cfg.glassCfg.z > 0.0; }
fn hasWalls() -> bool { return cfg.boundsCfg.y > 0.5 || isHourglass() || isSnow(); }

fn glassWidth(t: f32) -> f32 {
  let shoulder = max(t - 0.75, 0.0) / 0.33;
  return cfg.glassCfg.y + (cfg.glassCfg.x - cfg.glassCfg.y) * smoothstep(0.0, 0.75, t) * sqrt(max(1.0 - shoulder * shoulder, 0.0));
}

// Distance to the glass, positive inside. q starts from the middle of the neck.
fn glassDistance(q: vec2f) -> f32 {
  let high = cfg.glassCfg.z;
  let t = min(abs(q.y) / high, 1.0);
  let slope = (glassWidth(min(t + 0.01, 1.0)) - glassWidth(max(t - 0.01, 0.0))) / (0.02 * high);
  return min((glassWidth(t) - abs(q.x)) / sqrt(1.0 + slope * slope), high - abs(q.y));
}

// Nearest wall, obstacle or glass: g = distance, ba = direction away from it.
fn wallAt(uv: vec2f) -> vec4f {
  var wall = vec4f(0.0, 1000.0, 0.0, 0.0);
  if (cfg.boundsCfg.y > 0.5) { wall = sampleSolidUv(uv); }
  if (isSnow()) {
    let p = uv * ASPECT_VEC;
    let near = rockDistance(p);
    if (near < wall.g) { wall = vec4f(0.0, near, normalize(vec2f(-rockSlope(p.x), -1.0))); }
  }
  if (isHourglass()) {
    let q = (uv - vec2f(0.5, cfg.turnCfg.w)) * ASPECT_VEC;
    let near = glassDistance(q);
    if (near < wall.g) {
      let e = 0.002;
      let away = vec2f(glassDistance(q + vec2f(e, 0.0)) - glassDistance(q - vec2f(e, 0.0)),
                       glassDistance(q + vec2f(0.0, e)) - glassDistance(q - vec2f(0.0, e)));
      wall = vec4f(0.0, near, away / max(length(away), 1e-6));
    }
  }
  return wall;
}

// Even filling of the hourglass, from the top to the bottom of the part that is filled.
fn glassRow(i: i32) -> f32 {
  return glassWidth(abs(mix(cfg.fillCfg.x, cfg.fillCfg.y, (f32(i) + 0.5) / 128.0))) - 0.009;
}
fn glassSeed(u1: f32, u2: f32) -> vec2f {
  var total = 0.0;
  for (var i = 0; i < 128; i++) { total += glassRow(i); }
  var left = u2 * total;
  var t = 0.0;
  for (var i = 0; i < 128; i++) {
    let row = glassRow(i);
    t = mix(cfg.fillCfg.x, cfg.fillCfg.y, (f32(i) + clamp(left / row, 0.0, 1.0)) / 128.0);
    if (left <= row) { break; }
    left -= row;
  }
  return vec2f(0.8 + (2.0 * u1 - 1.0) * (glassWidth(abs(t)) - 0.009), cfg.turnCfg.w + t * cfg.glassCfg.z);
}

fn sampleFluidVelPhys(uv: vec2f) -> vec2f {
  if (cfg.boundsCfg.x > 0.5 && uv.x <= 0.0) {
    return vec2f(cfg.boundsCfg.z / 200.0, 0.0);
  }
  if (cfg.boundsCfg.y > 0.5 && sampleSolidUv(uv).g <= 0.0) {
    return vec2f(0.0);
  }
  let halfCell = 0.5 / vec2f(textureDimensions(velocityTex));
  let q = clamp(uv, vec2f(0.0), vec2f(1.0));
  let vx = textureSampleLevel(velocityTex, linSampler, q - vec2f(halfCell.x, 0.0), 0.0).x;
  let vy = textureSampleLevel(velocityTex, linSampler, q - vec2f(0.0, halfCell.y), 0.0).y;
  // Reference grid is 320x200 for domain 1.6x1.0 => both axes scale by 1/200.
  return finiteVec2(vec2f(vx, vy) * 0.005, vec2f(0.0));
}

// Exact branchless 2x2 analytic SVD: F = U * diag(s.x, s.y) * transpose(V)
// with det(U) = det(V) = +1 (pure rotations) and zero NaN/Inf on singular or zero F.
fn svd2d(f0: vec2f, f1: vec2f) -> Svd2 {
  let a = finiteF32(f0.x, 1.0);
  let b = finiteF32(f0.y, 0.0);
  let c = finiteF32(f1.x, 0.0);
  let d = finiteF32(f1.y, 1.0);

  let e = 0.5 * (a + d);
  let f = 0.5 * (a - d);
  let g = 0.5 * (c + b);
  let h = 0.5 * (c - b);

  let q = sqrt(max(e * e + h * h, 0.0));
  let r = sqrt(max(f * f + g * g, 0.0));

  let a1 = select(0.0, atan2(g, f), r > 1e-7);
  let a2 = select(0.0, atan2(-h, e), q > 1e-7);

  let angU = 0.5 * (a1 + a2);
  let angV = 0.5 * (a1 - a2);

  let cu = cos(angU);
  let su = sin(angU);
  let cv = cos(angV);
  let sv = sin(angV);

  return Svd2(
    vec2f(cu, su),
    vec2f(-su, cu),
    vec2f(cv, sv),
    vec2f(-sv, cv),
    vec2f(q + r, q - r)
  );
}

fn pushPosOutOfSolid(posIn: vec2f, margin: f32, dx: f32) -> vec2f {
  let lo = vec2f(2.05 * dx, 2.05 * dx);
  let hi = vec2f(1.6 - 2.05 * dx, 1.0 - 2.05 * dx);
  var p = clamp(posIn, lo, hi);
  if (cfg.boundsCfg.y < 0.5) {
    return p;
  }
  for (var iter = 0u; iter < 3u; iter++) {
    let sVal = wallAt(p * INV_ASPECT_VEC);
    if (sVal.g >= margin) {
      break;
    }
    let nLen = length(sVal.ba);
    if (nLen > 1e-4) {
      let nDir = sVal.ba / nLen;
      p = clamp(p + nDir * (margin - sVal.g + 0.002), lo, hi);
    } else {
      break;
    }
  }
  return p;
}

fn findClearSpawn(basePos: vec2f, seed: u32, dx: f32) -> vec2f {
  let margin = max(0.008, 1.2 * dx);
  let lo = vec2f(2.2 * dx, 2.2 * dx);
  let hi = vec2f(1.6 - 2.2 * dx, 1.0 - 2.2 * dx);
  var candidate = clamp(basePos, lo, hi);
  if (!hasWalls()) {
    return candidate;
  }
  if (wallAt(candidate * INV_ASPECT_VEC).g > margin) {
    return candidate;
  }
  let pushed = pushPosOutOfSolid(candidate, margin, dx);
  if (wallAt(pushed * INV_ASPECT_VEC).g > margin * 0.5) {
    return pushed;
  }
  for (var attempt = 0u; attempt < 10u; attempt++) {
    let s = seed + attempt * 1597u;
    let rx = 0.08 + 1.44 * hashU32(s * 2u + 3u);
    let ry = 0.08 + 0.48 * hashU32(s * 2u + 7u);
    let inGlass = vec2f(0.8 + (rx - 0.8) * cfg.glassCfg.x / 0.72, cfg.turnCfg.w - ry * cfg.glassCfg.z);
    let alt = clamp(select(vec2f(rx, ry), inGlass, isHourglass()), lo, hi);
    if (wallAt(alt * INV_ASPECT_VEC).g > margin) {
      return alt;
    }
  }
  return clamp(vec2f(0.22 + 1.16 * hashU32(seed + 41u), 0.12 + 0.14 * hashU32(seed + 53u)), lo, hi);
}

// Initial material formations showcasing each constitutive law cleanly.
@compute @workgroup_size(128)
fn seedParticles(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let total = u32(cfg.simCfg.z);
  let initFrom = u32(cfg.simCfg.w);
  if (i >= total || i < initFrom) {
    return;
  }

  let dx = cfg.gridCfg.z;
  let matId = u32(cfg.physCfg.x + 0.5);
  let seed = i * 733u + u32(cfg.dropBox.z) * 193u + 17u;
  // Water, jelly and sand start evenly spread (R2 sequence): random gaps would tear the jelly.
  let even = matId <= 2u || isHourglass();
  let u1 = select(hashU32(seed + 11u), f32(i * 3242174889u) / 4294967296.0, even);
  let u2 = select(hashU32(seed + 29u), f32(i * 2447445414u) / 4294967296.0, even);
  let u3 = hashU32(seed + 47u);

  var pos = vec2f(0.8, 0.5);
  var vel = vec2f(0.0, 0.0);
  var hue = fract(u3 * 0.65 + 0.15);
  var mVal = 1.0;
  var jInit = 1.0;
  let visTop = clamp(cfg.dropBox.w, 0.0, 0.55);

  if (matId == 0u) {
    // Eau libre: dramatic dam-break reservoir on the left + suspended splash wave on right.
    if (i < (total * 78u) / 100u) {
      pos = vec2f(0.08 + u1 * 0.58, 0.30 + u2 * 0.64);
      vel = vec2f(0.18, 0.0);
      hue = fract(u2 * 0.55 + u1 * 0.25);
    } else {
      let ang = u1 * 6.2831853;
      let rad = sqrt(u2) * 0.14;
      pos = vec2f(1.06 + cos(ang) * rad * 1.15, 0.30 + sin(ang) * rad * 0.85);
      vel = vec2f(-0.28, 0.12);
      hue = fract(0.45 + u3 * 0.35);
    }
  } else if (matId == 1u) {
    // Gelée élastique: ball, block, ring, small ball and bar, with particles in proportion to their area.
    let body = bodyOf(i);
    let ang = u1 * 6.2831853;
    let disc = vec2f(cos(ang), sin(ang));
    vel = vec2f(0.0, 0.05);
    if (body == 0) {
      pos = vec2f(0.32, 0.34) + disc * sqrt(u2) * 0.17;
      hue = 0.10 + u2 * 0.10;
    } else if (body == 1) {
      pos = vec2f(0.68 + u1 * 0.30, 0.14 + u2 * 0.30);
      hue = 0.30 + u2 * 0.10;
    } else if (body == 2) {
      pos = vec2f(1.26, 0.36) + disc * sqrt(mix(0.0081, 0.0361, u2));
      hue = 0.52 + u2 * 0.12;
    } else if (body == 3) {
      pos = vec2f(1.00, 0.66) + disc * sqrt(u2) * 0.115;
      hue = 0.72 + u2 * 0.08;
    } else {
      pos = vec2f(0.24 + u1 * 0.44, 0.72 + u2 * 0.12);
      hue = 0.86 + u1 * 0.10;
    }
  } else if (matId == 2u) {
    // Sable granulaire: elevated hourglass column ready to slump into a 30-deg cone.
    // Coloured layers, like sand art: the slides fold them.
    pos = vec2f(0.34 + u1 * 0.92, 0.16 + u2 * 0.50);
    vel = vec2f(0.0, 0.04);
    hue = fract(floor(u2 * 8.0) * 0.381966 + (u3 - 0.5) * 0.05 + 0.08);
    if (isWall()) {
      let home = wallHome(i);
      pos = home.xy;
      vel = vec2f(0.0);
      hue = home.z;
      if (hue > 1.5) { mVal = BALL_MASS; }
    } else if (cfg.fillCfg.x > 0.5 && !isHourglass()) {
      let columns = array<vec4f, ${CASTLE.length}>(${castleColumns});
      var c = 0u;
      while (c < ${CASTLE.length - 1}u && u1 > columns[c].w) { c++; }
      let before = select(0.0, columns[max(c, 1u) - 1u].w, c > 0u);
      let height = mix(columns[c].y, columns[c].z, u2);
      let width = (columns[c].w - before) * ${CASTLE_AREA.toFixed(6)} / (columns[c].z - columns[c].y);
      pos = vec2f(columns[c].x + width * (u1 - before) / (columns[c].w - before), 1.0 - 2.05 * dx - height);
      vel = vec2f(0.0);
      hue = sandHue(floor(pos.y / LAYER_HEIGHT), i);
    }
  } else if (matId == 3u) {
    // Neige: a slope ready to slide.
    let home = snowHome(i);
    pos = home.xy;
    hue = home.z;
  } else if (matId == 4u) {
    // Barrage bicolore (Dam Break): stratified lattice of two adjacent columns (gold + silver).
    // Even/odd interleaving ensures unbiased draw order along thin filaments.
    let isPhaseB = (i & 1u) == 1u;
    let phaseTotal = select((total + 1u) / 2u, total / 2u, isPhaseB);
    let localK = i / 2u;
    let yMin = visTop + (1.0 - visTop) * 0.24;
    let yMax = 1.0 - 2.3 * dx;
    let hCol = max(yMax - yMin, 0.1);
    let xMin = select(2.3 * dx, 0.43, isPhaseB);
    let xMax = select(0.43, 0.86, isPhaseB);
    let wCol = max(xMax - xMin, 0.05);
    let cols = max(1u, u32(round(sqrt(f32(phaseTotal) * (wCol / hCol)))));
    let rows = max(1u, (phaseTotal + cols - 1u) / cols);
    let cIdx = localK % cols;
    let rIdx = min(localK / cols, rows - 1u);
    let uLat = (f32(cIdx) + 0.5 + (u1 - 0.5) * 0.22) / f32(cols);
    let vLat = (f32(rIdx) + 0.5 + (u2 - 0.5) * 0.22) / f32(rows);
    pos = vec2f(mix(xMin, xMax, clamp(uLat, 0.0, 1.0)), mix(yMin, yMax, clamp(vLat, 0.0, 1.0)));
    vel = vec2f(0.0, 0.0);
    mVal = 1.0;
    hue = select(0.15, 0.85, isPhaseB);
    // Hydrostatic pre-compression via inverse Tait EOS eliminates frame-0 vertical bounce.
    let depth = max(0.0, pos.y - yMin);
    let bulkRef = liquidBulk();
    let pHydro = abs(cfg.physCfg.y) * depth;
    jInit = clamp(pow(1.0 + pHydro / bulkRef, -1.0 / 7.0), 0.80, 1.0);
  } else {
    // Rayleigh-Taylor (Bifluide multi-densité): heavy silver layer over light gold layer.
    // Top/bottom interleaving balances draw order across mushroom interfaces.
    let halfN = total / 2u;
    let k = select(i / 2u, min(halfN + i / 2u, total - 1u), (i & 1u) == 1u);
    let xMin = 2.3 * dx;
    let xMax = 1.6 - 2.3 * dx;
    let yMin = visTop + (1.0 - visTop) * 0.18;
    let yMax = 1.0 - 2.3 * dx;
    let wTank = max(xMax - xMin, 0.1);
    let hTank = max(yMax - yMin, 0.1);
    let cols = max(1u, u32(round(sqrt(f32(total) * (wTank / hTank)))));
    let rows = max(1u, (total + cols - 1u) / cols);
    let cIdx = k % cols;
    let rIdx = min(k / cols, rows - 1u);
    let uLat = (f32(cIdx) + 0.5 + (u1 - 0.5) * 0.20) / f32(cols);
    let vLat = (f32(rIdx) + 0.5 + (u2 - 0.5) * 0.20) / f32(rows);
    pos = vec2f(mix(xMin, xMax, clamp(uLat, 0.0, 1.0)), mix(yMin, yMax, clamp(vLat, 0.0, 1.0)));
    vel = vec2f(0.0, 0.0);

    // Multi-harmonic perturbed interface triggers graceful multi-plume Rayleigh-Taylor mushrooms.
    let xn = clamp((pos.x - xMin) / wTank, 0.0, 1.0);
    let amp = hTank * 0.028;
    let yBase = mix(yMin, yMax, 0.50);
    let yInt = yBase
      + amp * sin(xn * 6.2831853 * 5.0 + 0.35)
      + amp * 0.48 * cos(xn * 6.2831853 * 7.0 - 0.75)
      + amp * 0.25 * sin(xn * 6.2831853 * 3.0 + 1.10);
    let isHeavy = pos.y < yInt;
    mVal = select(1.0, 1.48, isHeavy);
    hue = select(0.15, 0.85, isHeavy);

    // Exact two-layer hydrostatic pre-compression keeps the top surface dead flat at t=0.
    let gAbs = abs(cfg.physCfg.y);
    let bulkRef = liquidBulk();
    let pHydro = select(
      1.48 * gAbs * max(0.0, yInt - yMin) + 1.0 * gAbs * max(0.0, pos.y - yInt),
      1.48 * gAbs * max(0.0, pos.y - yMin),
      isHeavy
    );
    jInit = clamp(pow(1.0 + pHydro / bulkRef, -1.0 / 7.0), 0.82, 1.0);
  }

  // Keep initial spawn cleanly inside the visible vertical band on ultrawide monitors.
  if (matId < 3u && visTop > 0.01 && !isWall()) {
    if (matId == 1u) { pos = vec2f(0.8, visTop + 0.05) + (pos - vec2f(0.8, 0.0)) * (0.92 - visTop); } // the discs stay round
    else if (cfg.fillCfg.x > 0.5) { pos.y = 1.0 - (1.0 - pos.y) * (1.0 - visTop); } // the castle stays on the floor
    else { pos.y = visTop + 0.05 + pos.y * (1.0 - visTop - 0.08); }
  }
  if (isHourglass()) {
    pos = glassSeed(u1, u2);
    vel = vec2f(0.0);
    hue = sandHue(floor(pos.y / LAYER_HEIGHT), i);
    if (matId == 5u) {
      // The heavy one above, the border a little tilted: the exchange starts on one side. Already pressed by its weight.
      let border = cfg.turnCfg.w + 0.4 * (pos.x - 0.8);
      let heavy = pos.y < border;
      let above = cfg.turnCfg.w + cfg.fillCfg.x * cfg.glassCfg.z;
      hue = select(0.15, 0.85, heavy);
      mVal = select(1.0, 1.48, heavy);
      let weight = abs(cfg.physCfg.y) * (1.48 * max(min(pos.y, border) - above, 0.0) + max(pos.y - border, 0.0));
      let bulk = liquidBulk();
      jInit = clamp(pow(1.0 + weight / bulk, -1.0 / 7.0), 0.82, 1.0);
    }
  }
  pos = findClearSpawn(pos, seed + 911u, dx);

  var p: MpmParticle;
  p.pos = pos;
  p.vel = vel;
  p.c0 = vec2f(0.0);
  p.c1 = vec2f(0.0);
  p.f0 = vec2f(jInit, 0.0);
  p.f1 = vec2f(0.0, 1.0);
  p.jp = select(1.0, 0.0, matId == 0u || matId >= 4u);
  if (isWall()) { p.jp = wallHome(i).w; }
  if (isSnow()) { p.jp = snowHome(i).w; }
  p.dust = 0.0;
  p.huePhase = hue;
  p.mass = mVal;
  particlesRW[i] = p;
}

// Interactive wave / chunk drop triggered by dropWave(x, y).
@compute @workgroup_size(128)
fn dropParticles(@builtin(global_invocation_id) id: vec3u) {
  let localIdx = id.x;
  let batchCount = u32(cfg.dropCfg.w);
  let total = u32(cfg.simCfg.z);
  if (localIdx >= batchCount || total == 0u) {
    return;
  }

  let idx = (u32(cfg.dropCfg.z) + localIdx) % total;
  if (isBall(idx)) { return; }
  let dx = cfg.gridCfg.z;
  let matId = u32(cfg.physCfg.x + 0.5);
  let seed = localIdx * 1013u + u32(cfg.dropBox.z) * 4099u + 71u;
  let u1 = hashU32(seed + 13u);
  let u2 = hashU32(seed + 37u);
  let u3 = hashU32(seed + 61u);

  let center = cfg.dropBox.xy;
  var pos = center;
  if (matId == 1u) {
    // Jelly: a whole body goes away and comes back as a block of the same area.
    let even = vec2f(f32(localIdx * 3242174889u), f32(localIdx * 2447445414u)) / 4294967296.0;
    pos = center + (even - 0.5) * sqrt(f32(batchCount) * dx * dx / cfg.layerCfg.z);
  } else {
    // Rounded droplet / wave block for Water, Sand, Snow.
    let ang = u1 * 6.2831853;
    let rad = sqrt(u2) * 0.145;
    pos = center + vec2f(cos(ang) * rad * 1.18, sin(ang) * rad * 0.92);
  }
  let visTopD = clamp(cfg.dropBox.w, 0.0, 0.55);
  pos.y = max(pos.y, visTopD + 0.06);
  pos = findClearSpawn(pos, seed + 313u, dx);

  let gSign = select(-1.0, 1.0, cfg.physCfg.y >= 0.0);
  let spreadX = (u1 - 0.5) * select(0.18, 0.36, matId == 0u);
  let dropVel = vec2f(select(spreadX, 0.0, matId == 1u), 0.32 * gSign);

  let isAltDrop = (u32(cfg.dropBox.z) & 1u) == 1u;
  var p: MpmParticle;
  p.pos = pos;
  p.vel = dropVel;
  p.c0 = vec2f(0.0);
  p.c1 = vec2f(0.0);
  p.f0 = vec2f(1.0, 0.0);
  p.f1 = vec2f(0.0, 1.0);
  p.jp = select(1.0, select(0.0, 0.35, matId == 0u), matId == 0u || matId >= 4u);
  p.dust = 0.0;
  p.huePhase = select(fract(u3 * 0.7 + cfg.boundsCfg.w), select(0.15, 0.85, isAltDrop), matId >= 4u);
  if (matId == 1u) { p.huePhase = fract(cfg.dropBox.z * 0.381966) * 0.9 + 0.08 * f32(localIdx) / f32(batchCount); }
  p.mass = select(1.0, select(1.0, 1.48, isAltDrop), matId == 5u);
  particlesRW[idx] = p;
}

// Clear fixed-point atomic grid (3 i32 per node: mass_fp, px_fp, py_fp).
@compute @workgroup_size(256)
fn clearMpmGrid(@builtin(global_invocation_id) id: vec3u) {
  let idx = id.x;
  let totalInts = u32(cfg.gridCfg.x) * u32(cfg.gridCfg.y * cfg.shadeCfg.z) * 3u;
  if (idx >= totalInts) {
    return;
  }
  atomicStore(&gridAtomic[idx], 0i);
}

// What one particle gives to the 3x3 nodes around it.
struct Transfer {
  baseNode: vec2i,
  fx: vec2f,
  baseMom: vec2f,
  aff0: vec2f,
  aff1: vec2f,
  mass: f32,
}

fn particlePos(raw: vec2f) -> vec2f {
  let dx = cfg.gridCfg.z;
  return clamp(finiteVec2(raw, vec2f(0.8, 0.5)), vec2f(2.0 * dx), vec2f(1.6 - 2.0 * dx, 1.0 - 2.0 * dx));
}

// 4 unified constitutive models + affine MLS-MPM transfer matrix.
// 'slot' is where the particle is read, 'who' its number: they differ in the sorted copy.
fn particleTransfer(slot: u32, who: u32) -> Transfer {
  let p = particlesRO[slot];
  let dtSub = cfg.simCfg.x;
  let dx = cfg.gridCfg.z;
  let invDx = cfg.gridCfg.w;
  let matId = u32(cfg.physCfg.x + 0.5);
  let stiffness = clamp(cfg.physCfg.z, 0.25, 3.0);
  let c2Cap = cfg.optCfg.w;

  let pos = particlePos(p.pos);
  let vel = clamp(finiteVec2(p.vel, vec2f(0.0)), vec2f(-4.5), vec2f(4.5));
  let c0 = clamp(finiteVec2(p.c0, vec2f(0.0)), vec2f(-80.0), vec2f(80.0));
  let c1 = clamp(finiteVec2(p.c1, vec2f(0.0)), vec2f(-80.0), vec2f(80.0));
  let mass = clamp(finiteF32(p.mass, 1.0), 0.1, 4.0);
  // Multi-density bifluid keeps identical reference volume V_p^0 = 1.0 so rho_p = mass / vol0 drives buoyancy.
  let vol0 = select(mass, 1.0, matId >= 4u);

  // Compute Kirchhoff stress tau = J * sigma = P * transpose(F), stored by columns (tau0, tau1).
  var tau0 = vec2f(0.0);
  var tau1 = vec2f(0.0);

  if (matId == 0u || matId >= 4u) {
    // 0 / 4 / 5: Free-surface & multi-density Tait EOS liquid.
    let isBi = matId >= 4u;
    let jVal = clamp(finiteF32(p.f0.x, 1.0), select(0.52, 0.58, isBi), select(1.55, 1.45, isBi));
    let bulkK = select(min(0.72 * stiffness, c2Cap / 4.2), liquidBulk(), isBi);
    let invJ7 = pow(jVal, -7.0);
    // Zero negative cohesion so splashes and droplets separate crisply in mid-air.
    let press = clamp(bulkK * (invJ7 - 1.0), 0.0, 5.0);
    // Low physical shear viscosity keeps Dam Break roll-ups crisp and RT mushroom stems cohesive.
    let biVisc = select(0.000032, 0.000095, matId == 5u) * (dx / 0.0045);
    let viscMu = select(0.00008 * (dx / 0.00625), biVisc, isBi);
    let sym00 = 2.0 * c0.x;
    let sym11 = 2.0 * c1.y;
    let sym01 = c0.y + c1.x;
    tau0 = vec2f(-press * jVal + viscMu * sym00, viscMu * sym01);
    tau1 = vec2f(viscMu * sym01, -press * jVal + viscMu * sym11);
  } else if (matId == 1u) {
    // 1: Gelée élastique — Corotated / Neo-Hookean elasticity via exact 2x2 SVD.
    let f0 = finiteVec2(p.f0, vec2f(1.0, 0.0));
    let f1 = finiteVec2(p.f1, vec2f(0.0, 1.0));
    let sv = svd2d(f0, f1);
    let sClamped = clamp(sv.s, vec2f(0.28), vec2f(2.6));
    let jVal = clamp(sClamped.x * sClamped.y, 0.15, 4.0);

    // Pure rotation R = U * transpose(V)
    let r0 = sv.u0 * sv.v0.x + sv.u1 * sv.v1.x;
    let r1 = sv.u0 * sv.v0.y + sv.u1 * sv.v1.y;

    let youngE = min(${JELLY_STIFFNESS} * stiffness, 0.34 * c2Cap);
    let nu = 0.32;
    // The more it is stretched, the more it resists: threads do not get thinner until they break.
    let far = sClamped - vec2f(1.0);
    let mu = youngE / (2.0 * (1.0 + nu)) * min(1.0 + ${JELLY_HARDENING} * dot(far, far), 3.0);
    let lam = (youngE * nu) / ((1.0 + nu) * (1.0 - 2.0 * nu));

    // Exact cofactor J * invTranspose(F) avoids any 1/J division singularity.
    let cof0 = vec2f(f1.y, -f1.x);
    let cof1 = vec2f(-f0.y, f0.x);

    // First Piola-Kirchhoff stress P = 2*mu*(F - R) + lambda*(J - 1)*J*F^{-T}
    let p0 = 2.0 * mu * (f0 - r0) + lam * (jVal - 1.0) * cof0;
    let p1 = 2.0 * mu * (f1 - r1) + lam * (jVal - 1.0) * cof1;

    // Kirchhoff stress tau = P * transpose(F) = J * sigma
    tau0 = p0 * f0.x + p1 * f1.x;
    tau1 = p0 * f0.y + p1 * f1.y;
  } else {
    // 2 / 3: Sable granulaire, neige — Hencky elasticity in log singular values (Klar et al. 2016).
    let f0 = finiteVec2(p.f0, vec2f(1.0, 0.0));
    let f1 = finiteVec2(p.f1, vec2f(0.0, 1.0));
    let sv = svd2d(f0, f1);
    let sSafe = clamp(sv.s, vec2f(0.20), vec2f(2.6));
    let eps = vec2f(log(sSafe.x), log(sSafe.y));
    let trEps = eps.x + eps.y;

    let youngE = min(select(select(1.45, ${SNOW_STIFFNESS}, matId == 3u), ${WALL_STIFFNESS.toFixed(1)}, isWall()) * stiffness, 0.72 * c2Cap);
    let nu = 0.25;
    let mu = youngE / (2.0 * (1.0 + nu));
    let lam = (youngE * nu) / ((1.0 + nu) * (1.0 - 2.0 * nu));

    let t0 = 2.0 * mu * eps.x + lam * trEps;
    let t1 = 2.0 * mu * eps.y + lam * trEps;

    // tau = U * diag(t0, t1) * transpose(U)
    tau0 = sv.u0 * (t0 * sv.u0.x) + sv.u1 * (t1 * sv.u1.x);
    tau1 = sv.u0 * (t0 * sv.u0.y) + sv.u1 * (t1 * sv.u1.y);
  }

  tau0 = clamp(finiteVec2(tau0, vec2f(0.0)), vec2f(-6.0), vec2f(6.0));
  tau1 = clamp(finiteVec2(tau1, vec2f(0.0)), vec2f(-6.0), vec2f(6.0));

  // Combined MLS-MPM affine transfer matrix: A = m * C - dtSub * (4 / dx^2) * vol0 * tau
  let stressCoeff = -dtSub * 4.0 * invDx * invDx * vol0;
  let aff0 = mass * c0 + stressCoeff * tau0;
  let aff1 = mass * c1 + stressCoeff * tau1;

  let xGrid = pos * invDx;
  let baseNode = vec2i(floor(xGrid - 0.5));
  return Transfer(baseNode + vec2i(0, bodyOf(who) * i32(cfg.gridCfg.y)), xGrid - vec2f(baseNode), mass * vel, aff0, aff1, mass);
}

// Quadratic B-spline weights on the 3 nodes of one axis.
fn splineWeights(fx: f32) -> vec3f {
  return vec3f(
    0.5 * (1.5 - fx) * (1.5 - fx),
    0.75 - (fx - 1.0) * (fx - 1.0),
    0.5 * (fx - 0.5) * (fx - 0.5)
  );
}

// Fixed-point (mass, momentum) given to one node. The tight clamp bounds each contribution.
fn nodeShare(t: Transfer, ox: i32, oy: i32, weight: f32) -> vec3i {
  let dpos = (vec2f(f32(ox), f32(oy)) - t.fx) * cfg.gridCfg.z;
  let mom = weight * (t.baseMom + t.aff0 * dpos.x + t.aff1 * dpos.y);
  let mClamped = clamp(weight * t.mass, 0.0, 2.0);
  let pClamped = clamp(finiteVec2(mom, vec2f(0.0)), vec2f(-8.0), vec2f(8.0));
  return vec3i(round(vec3f(mClamped, pClamped) * FP_SCALE));
}

fn addToGrid(node: vec2i, share: vec3i) {
  let cellBase = u32((node.y * i32(cfg.gridCfg.x) + node.x) * 3);
  atomicAdd(&gridAtomic[cellBase], share.x);
  atomicAdd(&gridAtomic[cellBase + 1u], share.y);
  atomicAdd(&gridAtomic[cellBase + 2u], share.z);
}

fn insideGrid(node: vec2i) -> bool {
  return all(node >= vec2i(0)) && all(node < vec2i(cfg.gridCfg.xy * vec2f(1.0, cfg.shadeCfg.z)));
}

// Particle-to-Grid (P2G), direct: every particle adds to the shared grid.
@compute @workgroup_size(128)
fn p2g(@builtin(global_invocation_id) id: vec3u) {
  let idx = id.x;
  if (idx >= u32(cfg.simCfg.z)) {
    return;
  }
  let t = particleTransfer(idx, idx);
  let wx = splineWeights(t.fx.x);
  let wy = splineWeights(t.fx.y);
  for (var oy = 0; oy < 3; oy++) {
    for (var ox = 0; ox < 3; ox++) {
      let node = t.baseNode + vec2i(ox, oy);
      let weight = wx[ox] * wy[oy];
      if (weight > 1e-6 && insideGrid(node)) {
        addToGrid(node, nodeShare(t, ox, oy, weight));
      }
    }
  }
}

// ---------------------------------------------------------------------------
// P2G for large counts. Half a million particles mean 13 million atomic additions per substep on a
// few thousand nodes, and they queue up. Once per frame the particles are copied, sorted by 4x4-cell
// tile; each workgroup then sums its 128 neighbours in its own memory and adds the totals to the grid.
// The substeps work on the copy, where neighbours are read together, and the particles then go back to
// their own place: the draw order stays. The sums are integers, so the grid is the same to the last
// bit whatever the order: a poor sort costs time, never accuracy.
// ---------------------------------------------------------------------------
const TILE: i32 = 4;
const TILE_ROWS: u32 = 256u; // tiles per row and rows of tiles stay below this

fn tileDims() -> vec2u {
  return (vec2u(cfg.gridCfg.xy * vec2f(1.0, cfg.shadeCfg.z)) + vec2u(3u)) / 4u;
}

fn tileOf(i: u32) -> vec2u {
  let node = vec2i(particlePos(particlesRO[i].pos) * cfg.gridCfg.w) + vec2i(0, bodyOf(i) * i32(cfg.gridCfg.y));
  return vec2u(max(node / TILE, vec2i(0)));
}

// tileAtomic: one counter per tile (row-major), then one total per row of tiles.
@compute @workgroup_size(256)
fn clearTiles(@builtin(global_invocation_id) id: vec3u) {
  let dims = tileDims();
  if (id.x < dims.x * dims.y + TILE_ROWS) {
    atomicStore(&tileAtomic[id.x], 0u);
  }
}

@compute @workgroup_size(128)
fn countTiles(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < u32(cfg.simCfg.z)) {
    let dims = tileDims();
    let tile = tileOf(id.x);
    atomicAdd(&tileAtomic[tile.y * dims.x + tile.x], 1u);
  }
}

var<workgroup> scan: array<u32, TILE_ROWS>;

// Exclusive prefix sum of scan[]; returns what stands before this lane.
fn prefixSum(lane: u32, own: u32) -> u32 {
  scan[lane] = own;
  workgroupBarrier();
  for (var step = 1u; step < TILE_ROWS; step *= 2u) {
    var before = 0u;
    if (lane >= step) {
      before = scan[lane - step];
    }
    workgroupBarrier();
    scan[lane] += before;
    workgroupBarrier();
  }
  return scan[lane] - own;
}

// One workgroup per row: counts become offsets within the row, the total goes to the end.
@compute @workgroup_size(TILE_ROWS)
fn scanTileRow(@builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) row: vec3u) {
  let dims = tileDims();
  let cell = row.x * dims.x + lane;
  var own = 0u;
  if (lane < dims.x) {
    own = atomicLoad(&tileAtomic[cell]);
  }
  let before = prefixSum(lane, own);
  if (lane < dims.x) {
    atomicStore(&tileAtomic[cell], before);
  }
  if (lane == TILE_ROWS - 1u) {
    atomicStore(&tileAtomic[dims.x * dims.y + row.x], before + own);
  }
}

// One workgroup: row totals become row offsets.
@compute @workgroup_size(TILE_ROWS)
fn scanTileRows(@builtin(local_invocation_index) lane: u32) {
  let dims = tileDims();
  let slot = dims.x * dims.y + lane;
  let before = prefixSum(lane, atomicLoad(&tileAtomic[slot]));
  atomicStore(&tileAtomic[slot], before);
}

@compute @workgroup_size(128)
fn orderByTile(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < u32(cfg.simCfg.z)) {
    let dims = tileDims();
    let tile = tileOf(id.x);
    let rowStart = atomicLoad(&tileAtomic[dims.x * dims.y + tile.y]);
    let slot = rowStart + atomicAdd(&tileAtomic[tile.y * dims.x + tile.x], 1u);
    orderRW[slot] = id.x;
    particlesRW[slot] = particlesRO[id.x];
  }
}

@compute @workgroup_size(128)
fn putBack(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < u32(cfg.simCfg.z)) {
    particlesRW[orderRO[id.x]] = particlesRO[id.x];
  }
}

// Nodes a workgroup sums on its own: three tiles side by side, their stencil and some drift.
const LOCAL_W: i32 = 16;
const LOCAL_H: i32 = 8;
var<workgroup> localSum: array<atomic<i32>, 384>;
var<workgroup> localMinX: atomic<i32>;
var<workgroup> localMinY: atomic<i32>;

@compute @workgroup_size(128)
fn p2gTiled(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {
  let live = id.x < u32(cfg.simCfg.z);
  var t: Transfer;
  if (live) {
    t = particleTransfer(id.x, orderRO[id.x]);
    // Offset by 65536 because workgroup memory starts at zero and this keeps a minimum.
    atomicMin(&localMinX, t.baseNode.x - 65536);
    atomicMin(&localMinY, t.baseNode.y - 65536);
  }
  workgroupBarrier();
  let origin = vec2i(atomicLoad(&localMinX), atomicLoad(&localMinY)) + 65536;
  if (live) {
    let wx = splineWeights(t.fx.x);
    let wy = splineWeights(t.fx.y);
    let at = t.baseNode - origin;
    let isLocal = at.x <= LOCAL_W - 3 && at.y <= LOCAL_H - 3;
    for (var oy = 0; oy < 3; oy++) {
      for (var ox = 0; ox < 3; ox++) {
        let node = t.baseNode + vec2i(ox, oy);
        let weight = wx[ox] * wy[oy];
        if (weight <= 1e-6 || !insideGrid(node)) {
          continue;
        }
        let share = nodeShare(t, ox, oy, weight);
        if (isLocal) {
          let slot = ((at.y + oy) * LOCAL_W + at.x + ox) * 3;
          atomicAdd(&localSum[slot], share.x);
          atomicAdd(&localSum[slot + 1], share.y);
          atomicAdd(&localSum[slot + 2], share.z);
        } else {
          addToGrid(node, share);
        }
      }
    }
  }
  workgroupBarrier();
  // 128 lanes, 128 nodes: each lane hands one total to the grid.
  let slot = i32(lane) * 3;
  let sum = vec3i(atomicLoad(&localSum[slot]), atomicLoad(&localSum[slot + 1]), atomicLoad(&localSum[slot + 2]));
  if (any(sum != vec3i(0))) {
    addToGrid(origin + vec2i(i32(lane) % LOCAL_W, i32(lane) / LOCAL_W), sum);
  }
}

// Mass and momentum of all the bodies of jelly on one node.
fn allBodies(node: vec2i) -> vec3f {
  let size = vec2i(cfg.gridCfg.xy);
  let at = clamp(node, vec2i(0), size - 1);
  var sum = vec3f(0.0);
  for (var body = 0; body < ${JELLY_BODIES}; body++) {
    let cell = u32(((at.y + body * size.y) * size.x + at.x) * 3);
    sum += vec3f(f32(atomicLoad(&gridAtomic[cell])), f32(atomicLoad(&gridAtomic[cell + 1u])), f32(atomicLoad(&gridAtomic[cell + 2u]))) * INV_FP_SCALE;
  }
  return sum;
}

// Two bodies of jelly on the same node: they cannot go through each other, but they slide and come apart (Bardenhagen 2000).
fn touchBodies(vel: vec2f, mass: f32, node: vec2i, body: i32) -> vec2f {
  let all = allBodies(node);
  // While the node is not full, there is still a gap between them.
  if (all.x - mass < 0.01 * all.x || all.x < 0.85 * cfg.layerCfg.z) { return vel; }
  let size = vec2i(cfg.gridCfg.xy);
  var toOther = vec2f(0.0);
  for (var k = 0; k < 4; k++) {
    let step = array<vec2i, 4>(vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1))[k];
    let at = clamp(node + step, vec2i(0), size - 1);
    let own = f32(atomicLoad(&gridAtomic[u32(((at.y + body * size.y) * size.x + at.x) * 3)])) * INV_FP_SCALE;
    toOther += vec2f(step) * (allBodies(at).x - 2.0 * own);
  }
  if (length(toOther) < 1e-4) { return vel; }
  let n = normalize(toOther);
  let mean = all.yz / all.x;
  let toward = dot(vel - mean, n);
  if (toward <= 0.0) { return vel; }
  let slide = vel - mean - toward * n;
  return mean + slide * max(1.0 - ${JELLY_GRIP} * toward / max(length(slide), 1e-6), 0.0);
}

// Grid update: unpack fixed-point momentum, apply gravity, strokes, wind, exact SDF solid collisions & bounds.
@compute @workgroup_size(8, 8)
fn updateMpmGrid(@builtin(global_invocation_id) id: vec3u) {
  let gridW = u32(cfg.gridCfg.x);
  let gridH = u32(cfg.gridCfg.y);
  if (id.x >= gridW || id.y >= gridH * u32(cfg.shadeCfg.z)) {
    return;
  }

  let nodeIdx = id.y * gridW + id.x;
  let cellBase = nodeIdx * 3u;
  let mFp = atomicLoad(&gridAtomic[cellBase]);
  if (mFp <= 0i) {
    gridVelRW[nodeIdx] = vec4f(0.0);
    return;
  }

  let pxFp = atomicLoad(&gridAtomic[cellBase + 1u]);
  let pyFp = atomicLoad(&gridAtomic[cellBase + 2u]);

  let mass = f32(mFp) * INV_FP_SCALE;
  var vel = finiteVec2(vec2f(f32(pxFp), f32(pyFp)) * INV_FP_SCALE / max(mass, 1e-6), vec2f(0.0));

  let dtSub = cfg.simCfg.x;
  let dx = cfg.gridCfg.z;
  let matId = u32(cfg.physCfg.x + 0.5);
  let uv = vec2f(f32(id.x), f32(id.y % gridH)) / vec2f(f32(gridW), f32(gridH));

  if (cfg.shadeCfg.z > 1.5) { vel = touchBodies(vel, mass, vec2i(id.xy) % vec2i(cfg.gridCfg.xy), i32(id.y / gridH)); }

  // Gravity (positive Y points downward in Sillage UV space).
  vel += vec2f(cfg.tiltCfg.x, cfg.physCfg.y) * dtSub;

  // Interactive gestures and persistent studio elements (brush, vortex, blackhole, jet, source, eraser).
  let strokeCount = min(u32(cfg.physCfg.w), 256u);
  let brushR = max(cfg.viewCfg.z, 0.008);
  let forceGain = cfg.viewCfg.w;

  // Gestures are made on the picture: while the tank turns, they are applied there.
  let turning = cfg.turnCfg.y != 0.0;
  let seen = select(uv, outOfTank(uv), turning);
  vel = toPicture(vel);
  for (var si = 0u; si < strokeCount; si++) {
    let s = strokesBuf[si];
    let kind = u32(s.style.x + 0.5);
    if (kind == 0u) {
      if (isWall()) { continue; } // the ball follows the pointer instead
      let path = (s.seg.zw - s.seg.xy) * ASPECT_VEC;
      let offs = (seen - s.seg.xy) * ASPECT_VEC;
      let segLen2 = max(dot(path, path), 1e-6);
      let tSeg = clamp(dot(offs, path) / segLen2, 0.0, 1.0);
      let rad = max(brushR * s.force.w, 0.008);
      let q = (offs - path * tSeg) / rad;
      let falloff = exp(-dot(q, q) * 1.1);
      if (falloff > 0.002) {
        let goalV = clamp(s.force.xy * 0.005 * 2.1, vec2f(-3.0), vec2f(3.0));
        let blendK = 1.0 - exp(-dtSub * 22.0 * max(forceGain, 0.2) * falloff);
        let swirl = forceGain * falloff * 0.55 * s.force.z * vec2f(-q.y, q.x) * dtSub;
        vel += (goalV - vel) * blendK + swirl;
      }
    } else if (kind == 5u) {
      // Eraser tip calms and damps material smoothly.
      let path = (s.seg.zw - s.seg.xy) * ASPECT_VEC;
      let offs = (seen - s.seg.xy) * ASPECT_VEC;
      let tSeg = clamp(dot(offs, path) / max(dot(path, path), 1e-6), 0.0, 1.0);
      let rad = max(brushR * s.force.w, 0.01);
      let q = (offs - path * tSeg) / rad;
      let falloff = exp(-dot(q, q) * 1.1);
      vel *= exp(-dtSub * s.style.w * 20.0 * falloff);
    } else {
      let d = (seen - s.seg.xy) * ASPECT_VEC;
      let r = max(brushR * s.force.w * 1.4, 0.015);
      let r2 = dot(d, d);
      if (kind == 1u) {
        // Vortex swirl.
        let f = exp(-r2 / (r * r));
        let dist = max(sqrt(r2), 0.008);
        let tang = vec2f(-d.y, d.x) / dist;
        vel += s.style.w * s.force.z * tang * 3.4 * f * dtSub;
      } else if (kind == 2u) {
        // Black hole: inward pull + swirl.
        let f = exp(-r2 / (1.8 * r * r));
        let dist = sqrt(r2 + 0.0004);
        let inward = -d / dist;
        let tang = vec2f(-d.y, d.x) / dist;
        vel += s.style.w * f * (inward * 3.8 + s.force.z * tang * 2.5) * dtSub;
      } else if (kind == 3u) {
        // Directed jet.
        let along = dot(d, s.force.xy);
        let across = dot(d, vec2f(-s.force.y, s.force.x));
        let jf = exp(-pow((along - 0.9 * r) / (1.8 * r), 2.0) - pow(across / (0.65 * r), 2.0));
        let goalV = clamp(s.style.w * 1.65 * s.force.xy, vec2f(-3.2), vec2f(3.2));
        vel += (goalV - vel) * (1.0 - exp(-dtSub * 14.0 * jf));
      } else {
        // Source: radial outward push.
        let f = exp(-r2 / (r * r));
        let dist = max(sqrt(r2), 0.006);
        vel += s.style.w * (d / dist) * 2.4 * f * dtSub;
      }
    }
  }
  vel = toTank(vel);

  // Optional subtle wind-tunnel velocity coupling when tunnel mode is active.
  if (cfg.boundsCfg.x > 0.5 && cfg.optCfg.y > 0.001) {
    let windV = sampleFluidVelPhys(uv);
    let dragAlpha = 1.0 - exp(-dtSub * cfg.optCfg.y);
    vel += (windV - vel) * dragAlpha;
  }

  // Wall friction coefficient per material (near-zero free-slip for crisp water & bifluid).
  var muWall = select(0.003, 0.001, matId >= 4u);
  if (matId == 1u) {
    muWall = 0.35;
  } else if (matId == 2u) {
    muWall = 0.58 + 0.6 * cfg.glassCfg.w; // wet sand sticks to the floor
  } else if (matId == 3u) {
    muWall = 0.9;
  }

  // Exact SDF obstacle & painted-wall collisions with Coulomb tangential friction.
  if (hasWalls()) {
    let sVal = wallAt(uv);
    if (isSnow()) { muWall = cfg.shadeCfg.y; }
    if (isHourglass()) { muWall *= mix(0.15, 1.0, smoothstep(0.85, 1.0, abs(sVal.a))); } // glass slides, its floor holds
    let gridMargin = 1.25 * dx;
    if (sVal.g <= gridMargin) {
      let nLen = length(sVal.ba);
      if (nLen > 1e-4) {
        let nDir = sVal.ba / nLen;
        let vn = dot(vel, nDir);
        if (vn < 0.0) {
          let vt = vel - vn * nDir;
          let vtLen = length(vt);
          if (vtLen <= -muWall * vn) {
            vel = vec2f(0.0);
          } else {
            vel = vt + (vt / max(vtLen, 1e-6)) * (muWall * vn);
          }
        }
      } else {
        vel = vec2f(0.0);
      }
    }
  }

  // Domain boundary conditions (2-cell margin) with material-appropriate friction.
  let ix = i32(id.x);
  let iy = i32(id.y % gridH);
  let iW = i32(gridW);
  let iH = i32(gridH);

  if (ix < 2 && vel.x < 0.0) {
    let vn = vel.x;
    vel.x = 0.0;
    let vt = abs(vel.y);
    if (vt <= -muWall * vn) {
      vel.y = 0.0;
    } else {
      vel.y -= sign(vel.y) * (-muWall * vn);
    }
  }
  if (ix >= iW - 2 && vel.x > 0.0) {
    let vn = -vel.x;
    vel.x = 0.0;
    let vt = abs(vel.y);
    if (vt <= -muWall * vn) {
      vel.y = 0.0;
    } else {
      vel.y -= sign(vel.y) * (-muWall * vn);
    }
  }
  let topCell = max(2, i32(ceil(clamp(cfg.dropBox.w, 0.0, 0.55) * f32(gridH))) + 2);
  if (iy < topCell && vel.y < 0.0) {
    vel.y = 0.0;
  }
  if (iy >= iH - 2 && vel.y > 0.0) {
    let vn = -vel.y;
    vel.y = 0.0;
    let vt = abs(vel.x);
    if (vt <= -muWall * vn) {
      vel.x = 0.0;
    } else {
      vel.x -= sign(vel.x) * (-muWall * vn);
    }
  }

  let maxGridV = select(4.5, 6.8, matId == 0u || matId >= 4u);
  vel = clamp(finiteVec2(vel, vec2f(0.0)), vec2f(-maxGridV), vec2f(maxGridV));
  gridVelRW[nodeIdx] = vec4f(vel, mass, 0.0);
}

// Grid-to-Particle (G2P): B-spline gather, affine C, F/plasticity update, advection & strict SDF push-out.
@compute @workgroup_size(128)
fn g2p(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < u32(cfg.simCfg.z)) { moveParticle(id.x, id.x); }
}

@compute @workgroup_size(128)
fn g2pTiled(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < u32(cfg.simCfg.z)) { moveParticle(id.x, orderRO[id.x]); }
}

fn moveParticle(slot: u32, idx: u32) {
  var p = particlesRW[slot];
  let dtSub = cfg.simCfg.x;
  let gridW = i32(cfg.gridCfg.x);
  let gridH = i32(cfg.gridCfg.y);
  let dx = cfg.gridCfg.z;
  let invDx = cfg.gridCfg.w;
  let matId = u32(cfg.physCfg.x + 0.5);

  let pos = clamp(finiteVec2(p.pos, vec2f(0.8, 0.5)), vec2f(2.0 * dx), vec2f(1.6 - 2.0 * dx, 1.0 - 2.0 * dx));
  let xGrid = pos * invDx;
  let baseNode = vec2i(floor(xGrid - 0.5));
  let fx = xGrid - vec2f(baseNode);

  let wx = array<f32, 3>(
    0.5 * (1.5 - fx.x) * (1.5 - fx.x),
    0.75 - (fx.x - 1.0) * (fx.x - 1.0),
    0.5 * (fx.x - 0.5) * (fx.x - 0.5)
  );
  let wy = array<f32, 3>(
    0.5 * (1.5 - fx.y) * (1.5 - fx.y),
    0.75 - (fx.y - 1.0) * (fx.y - 1.0),
    0.5 * (fx.y - 0.5) * (fx.y - 0.5)
  );

  var density = 0.0;
  var newVel = vec2f(0.0);
  var newC0 = vec2f(0.0);
  var newC1 = vec2f(0.0);
  let cFactor = 4.0 * invDx * invDx;
  let body = bodyOf(idx);

  for (var oy = 0; oy < 3; oy++) {
    let ny = clamp(baseNode.y + oy, 0, gridH - 1);
    let rowOffset = (ny + body * gridH) * gridW;
    for (var ox = 0; ox < 3; ox++) {
      let nx = clamp(baseNode.x + ox, 0, gridW - 1);
      let weight = wx[ox] * wy[oy];
      let node = gridVelRO[u32(rowOffset + nx)];
      let gVel = node.xy;
      density += weight * node.z;
      let dpos = (vec2f(f32(ox), f32(oy)) - fx) * dx;
      newVel += weight * gVel;
      let wFactor = cFactor * weight;
      newC0 += (wFactor * dpos.x) * gVel;
      newC1 += (wFactor * dpos.y) * gVel;
    }
  }

  // Near-zero ambient damping for fluid modes so waves, splashes & plumes stay lively.
  let isFluid = matId == 0u || matId >= 4u;
  let dampF = select(0.9994, select(0.99992, 0.99997, matId >= 4u), isFluid);
  let maxPartV = select(4.5, 6.8, isFluid);
  newVel = clamp(finiteVec2(newVel, vec2f(0.0)) * dampF, vec2f(-maxPartV), vec2f(maxPartV));
  newC0 = clamp(finiteVec2(newC0, vec2f(0.0)), vec2f(-90.0), vec2f(90.0));
  newC1 = clamp(finiteVec2(newC1, vec2f(0.0)), vec2f(-90.0), vec2f(90.0));

  // A particle forgets little by little that it is packed, and the matter would shrink: the grid reminds it.
  let packed = clamp(density / max(cfg.layerCfg.z * max(p.mass, 1.0), 0.01), 1.0, 2.0);

  let ball = isBall(idx);
  if (ball && cfg.aimCfg.z > 0.5) {
    let off = ballOffset(idx);
    let want = (cfg.aimCfg.xy + p.f0 * off.x + p.f1 * off.y - pos) * 14.0;
    newVel = mix(newVel, want * min(1.0, 3.6 / max(length(want), 1e-4)), 1.0 - exp(-dtSub * 60.0));
    newC0 = vec2f(0.0);
    newC1 = vec2f(0.0);
  }

  // Update deformation gradient F & plasticity projection.
  if (isFluid) {
    let trC = newC0.x + newC1.y;
    let jMin = select(0.55, 0.58, matId >= 4u);
    let jMax = select(1.50, 1.45, matId >= 4u);
    var jNext = clamp(finiteF32(p.f0.x, 1.0) * (1.0 + dtSub * trC), jMin, jMax);
    if (matId == 0u) { jNext = mix(jNext, clamp(cfg.layerCfg.z / max(density, 0.01), 0.5, 1.2), cfg.layerCfg.w); }
    p.f0 = vec2f(jNext, 0.0);
    p.f1 = vec2f(0.0, 1.0);
    if (matId == 0u) {
      // Track aerated splash foam memory in jp.
      let spd = length(newVel);
      let shear = length(newC0) + length(newC1);
      // Air enters at the surface only, where the water is fast and torn; then the current carries it.
      let open = 1.0 - smoothstep(0.65, 1.0, density / max(cfg.layerCfg.z, 0.01));
      let foamPulse = open * smoothstep(0.5, 1.6, spd) * (0.45 + 0.9 * smoothstep(8.0, 40.0, shear));
      let prevFoam = clamp(finiteF32(p.jp, 0.0), 0.0, 1.5) * exp(-dtSub * 0.8);
      p.jp = clamp(mix(prevFoam, max(prevFoam, foamPulse), 1.0 - exp(-dtSub * 14.0)), 0.0, 1.5);
    } else {
      // Subtle flow-depth cue (compression + speed) for razor-sharp bifluid internal contrast.
      let cue = clamp((1.0 - jNext) * 4.0 + length(newVel) * 0.16, -0.20, 0.55);
      p.jp = mix(clamp(finiteF32(p.jp, 0.0), -0.25, 0.60), cue, 0.22);
    }
  } else {
    let m0 = vec2f(1.0 + dtSub * newC0.x, dtSub * newC0.y);
    let m1 = vec2f(dtSub * newC1.x, 1.0 + dtSub * newC1.y);
    let curF0 = finiteVec2(p.f0, vec2f(1.0, 0.0));
    let curF1 = finiteVec2(p.f1, vec2f(0.0, 1.0));
    let ft0 = m0 * curF0.x + m1 * curF0.y;
    let ft1 = m0 * curF1.x + m1 * curF1.y;

    let sv = svd2d(ft0, ft1);

    if (matId == 1u || ball) {
      // Gelée: elastic singular-value safety clamp.
      let sNew = clamp(sv.s, vec2f(0.30), vec2f(2.60));
      p.f0 = sv.u0 * (sNew.x * sv.v0.x) + sv.u1 * (sNew.y * sv.v1.x);
      p.f1 = sv.u0 * (sNew.x * sv.v0.y) + sv.u1 * (sNew.y * sv.v1.y);
      p.jp = clamp(sNew.x * sNew.y, 0.25, 3.0);
    } else if (matId == 2u) {
      // Sable: Drucker-Prager log singular-value projection onto the friction cone.
      let sSafe = clamp(sv.s, vec2f(0.05), vec2f(4.0));
      let eps = vec2f(log(sSafe.x), log(sSafe.y));
      let trEps = eps.x + eps.y;
      var epsProj = eps;
      // Wet grains hold together while they are packed. Once torn apart they are loose, until pressed again.
      // Bricks and mortar break for good, and the break raises dust.
      let strength = p.jp;
      let hold = cfg.fillCfg.w * select(smoothstep(0.55, 0.9, density / max(cfg.layerCfg.z, 0.01)), strength, isWall());
      var torn = trEps - hold;
      if (trEps > hold) {
        // Pulled too far: project to the tip of the cone.
        epsProj = vec2f(0.5 * hold);
      } else {
        let dev = eps - vec2f(0.5 * trEps);
        let devNorm = length(dev);
        // For nu = 0.25 in 2D: (d*lambda + 2*mu) / (2*mu) = (lambda + mu)/mu = 2.0.
        let deltaGamma = devNorm + 2.0 * (trEps - hold) * cfg.fillCfg.z;
        torn = deltaGamma;
        if (deltaGamma > 0.0) {
          epsProj = eps - (deltaGamma / max(devNorm, 1e-6)) * dev;
        }
      }
      epsProj -= vec2f(0.5 * cfg.layerCfg.w * max(0.0, epsProj.x + epsProj.y - hold + log(packed)));
      let sNew = clamp(vec2f(exp(epsProj.x), exp(epsProj.y)), vec2f(0.25), vec2f(2.5));
      p.f0 = sv.u0 * (sNew.x * sv.v0.x) + sv.u1 * (sNew.y * sv.v1.x);
      p.f1 = sv.u0 * (sNew.x * sv.v0.y) + sv.u1 * (sNew.y * sv.v1.y);
      p.jp = clamp(-trEps * 4.0, 0.0, 1.0);
      if (isWall()) {
        p.jp = max(0.0, strength - max(torn, 0.0) * 25.0);
        if (p.jp < 0.05) { p.jp = 0.0; }
      }
      if (cfg.aimCfg.w > 0.0) {
        // Dust comes from what breaks, and from loose grains that are stopped short.
        let shock = length(newVel - p.vel - vec2f(cfg.tiltCfg.x, cfg.physCfg.y) * dtSub);
        let loose = select(0.0, 1.0, strength == 0.0);
        p.dust += loose * max(shock - 8.0 * dtSub, 0.0) * 0.5 + select(0.0, 1.0, strength > 0.0 && p.jp == 0.0);
      }
    } else {
      // Neige: holds together, tears into blocks, and gets smaller and stronger when it is pressed.
      let sSafe = clamp(sv.s, vec2f(0.05), vec2f(4.0));
      var eps = vec2f(log(sSafe.x), log(sSafe.y));
      let strength = clamp(finiteF32(p.jp, 0.0), 0.0, 1.8);
      let hold = cfg.fillCfg.w * strength;
      let ratio = density / max(cfg.layerCfg.z, 0.01);
      let trEps = eps.x + eps.y;
      var torn = trEps - hold;
      var pressed = 0.0;
      if (torn > 0.0) {
        eps = vec2f(0.5 * hold);
      } else {
        // The denser it is, the harder it is to press.
        pressed = max(-trEps - 0.12 * exp(2.5 * max(ratio - 1.0, 0.0)), 0.0);
        eps += vec2f(0.5 * pressed);
        let tr = eps.x + eps.y;
        let dev = eps - vec2f(0.5 * tr);
        let devNorm = length(dev);
        torn = max(devNorm + 2.0 * (tr - hold) * cfg.fillCfg.z, 0.0);
        eps -= (torn / max(devNorm, 1e-6)) * dev;
      }
      eps -= vec2f(0.5 * cfg.layerCfg.w * max(0.0, eps.x + eps.y - hold + log(max(ratio, 0.01) / 1.8)));
      let sNew = clamp(exp(eps), vec2f(0.25), vec2f(2.5));
      p.f0 = sv.u0 * (sNew.x * sv.v0.x) + sv.u1 * (sNew.y * sv.v1.x);
      p.f1 = sv.u0 * (sNew.x * sv.v0.y) + sv.u1 * (sNew.y * sv.v1.y);
      p.jp = min(strength - torn * (20.0) + pressed * 3.0, 1.8);
      if (p.jp < 0.05) { p.jp = 0.0; }
      if (cfg.aimCfg.w > 0.0) {
        let shock = length(newVel - p.vel - vec2f(cfg.tiltCfg.x, cfg.physCfg.y) * dtSub);
        p.dust += select(0.0, 1.0, p.jp < 0.3) * max(shock - 8.0 * dtSub, 0.0) * 0.5 + select(0.0, 1.0, strength > 0.0 && p.jp == 0.0);
      }
    }
  }

  // Integrate particle position and clamp inside active interior domain.
  let minB = vec2f(2.05 * dx, 2.05 * dx);
  let maxB = vec2f(1.6 - 2.05 * dx, 1.0 - 2.05 * dx);
  var nextPos = pos + newVel * dtSub;

  if (nextPos.x < minB.x) { nextPos.x = minB.x; newVel.x = max(newVel.x, 0.0); }
  if (nextPos.x > maxB.x) { nextPos.x = maxB.x; newVel.x = min(newVel.x, 0.0); }
  if (nextPos.y < minB.y) { nextPos.y = minB.y; newVel.y = max(newVel.y, 0.0); }
  if (nextPos.y > maxB.y) { nextPos.y = maxB.y; newVel.y = min(newVel.y, 0.0); }

  // Strict SDF obstacle containment: zero particles end up inside obstacles or painted walls.
  if (hasWalls()) {
    let pMargin = max(0.0045, 0.9 * dx);
    for (var pushIt = 0u; pushIt < 2u; pushIt++) {
      let sVal = wallAt(nextPos * INV_ASPECT_VEC);
      if (sVal.g >= pMargin) {
        break;
      }
      let nLen = length(sVal.ba);
      if (nLen > 1e-4) {
        let nDir = sVal.ba / nLen;
        nextPos = clamp(nextPos + nDir * (pMargin - sVal.g + 0.0015), minB, maxB);
        let vn = dot(newVel, nDir);
        if (vn < 0.0) {
          newVel -= vn * nDir;
        }
      } else {
        break;
      }
    }
  }

  p.pos = nextPos;
  p.vel = newVel;
  p.c0 = newC0;
  p.c1 = newC1;
  particlesRW[slot] = p;
}

// Clear the density/height splat buffer (4 i32 per cell: mass, vx, vy, aux).
@compute @workgroup_size(256)
fn clearSplat(@builtin(global_invocation_id) id: vec3u) {
  let idx = id.x;
  let totalInts = u32(cfg.renderCfg.x) * u32(cfg.renderCfg.y * cfg.shadeCfg.z) * 4u;
  if (idx >= totalInts) {
    return;
  }
  atomicStore(&splatAtomic[idx], 0i);
}

// Splat particles onto the density/velocity/foam map with 3x3 B-spline weights.
// The two-phase models put (silver share, speed, swirl) in the place of (velocity, foam), the jelly (colour, stretch, -).
@compute @workgroup_size(128)
fn splatMpm(@builtin(global_invocation_id) id: vec3u) {
  let idx = id.x;
  let total = u32(cfg.simCfg.z);
  if (idx >= total) {
    return;
  }

  let p = particlesRO[idx];
  let sw = i32(cfg.renderCfg.x);
  let sh = i32(cfg.renderCfg.y);
  let invSplatDx = f32(sh);
  let isBi = cfg.physCfg.x > 3.5;

  let pos = clamp(finiteVec2(p.pos, vec2f(0.8, 0.5)), vec2f(0.01), vec2f(1.59, 0.99));
  var vel = clamp(finiteVec2(p.vel, vec2f(0.0)), vec2f(-4.5), vec2f(4.5));
  let auxVal = clamp(finiteF32(p.jp, 0.0), select(0.0, -0.2, isBi), 2.0);
  if (isBi) { vel = vec2f(select(0.0, 1.0, p.huePhase > 0.5), length(vel)); }
  // Difference between the longest and the shortest direction of the stretch.
  if (isJelly()) { vel = vec2f(p.huePhase, sqrt(max(dot(p.f0, p.f0) + dot(p.f1, p.f1) - 2.0 * (p.f0.x * p.f1.y - p.f0.y * p.f1.x), 0.0))); }

  let xSplat = pos * invSplatDx - 0.5; // node i is drawn at the middle of texel i
  let baseNode = vec2i(floor(xSplat - 0.5));
  let fx = xSplat - vec2f(baseNode);

  let wx = array<f32, 3>(
    0.5 * (1.5 - fx.x) * (1.5 - fx.x),
    0.75 - (fx.x - 1.0) * (fx.x - 1.0),
    0.5 * (fx.x - 0.5) * (fx.x - 0.5)
  );
  let wy = array<f32, 3>(
    0.5 * (1.5 - fx.y) * (1.5 - fx.y),
    0.75 - (fx.y - 1.0) * (fx.y - 1.0),
    0.5 * (fx.y - 0.5) * (fx.y - 0.5)
  );

  for (var oy = 0; oy < 3; oy++) {
    let ny = baseNode.y + oy;
    if (ny < 0 || ny >= sh) {
      continue;
    }
    let rowBase = (ny + bodyOf(idx) * sh) * sw;
    for (var ox = 0; ox < 3; ox++) {
      let nx = baseNode.x + ox;
      if (nx < 0 || nx >= sw) {
        continue;
      }
      let w = wx[ox] * wy[oy];
      if (w <= 1e-5) {
        continue;
      }
      let cBase = u32((rowBase + nx) * 4);
      atomicAdd(&splatAtomic[cBase], i32(round(w * SPLAT_SCALE)));
      atomicAdd(&splatAtomic[cBase + 1u], i32(round(clamp(vel.x * w, -4.0, 4.0) * SPLAT_SCALE)));
      atomicAdd(&splatAtomic[cBase + 2u], i32(round(clamp(vel.y * w, -4.0, 4.0) * SPLAT_SCALE)));
      atomicAdd(&splatAtomic[cBase + 3u], i32(round(clamp(auxVal * w, -2.0, 2.0) * SPLAT_SCALE)));
    }
  }
}

// Resolve fixed-point splat grid into rgba16float surface texture.
@compute @workgroup_size(8, 8)
fn resolveSplat(@builtin(global_invocation_id) id: vec3u) {
  let sw = u32(cfg.renderCfg.x);
  let sh = u32(cfg.renderCfg.y * cfg.shadeCfg.z);
  if (id.x >= sw || id.y >= sh) {
    return;
  }

  let cBase = (id.y * sw + id.x) * 4u;
  let mFp = atomicLoad(&splatAtomic[cBase]);
  if (mFp <= 0i) {
    textureStore(surfaceDstTex, id.xy, vec4f(0.0));
    return;
  }

  let vxFp = atomicLoad(&splatAtomic[cBase + 1u]);
  let vyFp = atomicLoad(&splatAtomic[cBase + 2u]);
  let auxFp = atomicLoad(&splatAtomic[cBase + 3u]);

  let rawMass = f32(mFp) * INV_SPLAT_SCALE;
  if (cfg.physCfg.x > 3.5) {
    let sums = vec4f(rawMass, vec3f(f32(vxFp), f32(vyFp), f32(auxFp)) * INV_SPLAT_SCALE);
    textureStore(surfaceDstTex, id.xy, sums / cfg.tiltCfg.z);
    return;
  }
  if (isJelly()) {
    // Full even where it is stretched; the sums follow the cover.
    let full = min(rawMass / (0.6 * cfg.layerCfg.z * pow(cfg.gridCfg.y / cfg.renderCfg.y, 2.0)), 1.0);
    textureStore(surfaceDstTex, id.xy, vec4f(full, vec2f(f32(vxFp), f32(vyFp)) / f32(mFp) * full, full));
    return;
  }
  var baseDens = max(0.85, cfg.simCfg.z / 16000.0) * 64000.0 / (cfg.renderCfg.x * cfg.renderCfg.y);
  if (isHourglass()) { baseDens = 1.15 * cfg.layerCfg.z * pow(cfg.gridCfg.y / cfg.renderCfg.y, 2.0); }
  let normDens = clamp(rawMass / baseDens, 0.0, 4.0);
  let invM = 1.0 / max(rawMass, 1e-5);
  let avgVx = clamp(f32(vxFp) * INV_SPLAT_SCALE * invM, -4.5, 4.5);
  let avgVy = clamp(f32(vyFp) * INV_SPLAT_SCALE * invM, -4.5, 4.5);
  let avgAux = clamp(f32(auxFp) * INV_SPLAT_SCALE * invM, 0.0, 2.5);

  textureStore(surfaceDstTex, id.xy, vec4f(normDens, avgVx, avgVy, avgAux));
}

// Smoothing of the splat map. Water keeps two scales (see fragWater), jelly a wide one (rounded
// edges), sand, snow and the two-phase models a short one.
fn ownMap(p: vec2i) -> vec2i { return vec2i(0, p.y / i32(cfg.renderCfg.y) * i32(cfg.renderCfg.y)); } // where the map of this body starts

// Jelly: the alpha channel becomes a much wider average, the thickness of the body.
fn widen(p: vec2i, step: vec2i) {
  if (any(vec2u(p) >= textureDimensions(surfaceSrcTex))) { return; }
  let least = ownMap(p);
  let most = least + vec2i(cfg.renderCfg.xy) - 1;
  var sum = 0.0;
  var total = 0.0;
  for (var k = -7; k <= 7; k++) {
    let w = exp(-f32(k * k) / 13.0);
    sum += textureLoad(surfaceSrcTex, clamp(p + step * k, least, most), 0).a * w;
    total += w;
  }
  textureStore(surfaceDstTex, p, vec4f(textureLoad(surfaceSrcTex, p, 0).rgb, sum / total));
}
@compute @workgroup_size(8, 8)
fn widenH(@builtin(global_invocation_id) id: vec3u) { widen(vec2i(id.xy), vec2i(3, 0)); }
@compute @workgroup_size(8, 8)
fn widenV(@builtin(global_invocation_id) id: vec3u) { widen(vec2i(id.xy), vec2i(0, 3)); }

fn smoothSplat(p: vec2i, step: vec2i, first: bool) -> vec4f {
  let last = vec2i(textureDimensions(surfaceSrcTex)) - 1;
  let matId = u32(cfg.physCfg.x + 0.5);
  let short5 = array<f32, 3>(0.375, 0.25, 0.0625);
  var fine = 0.0;
  var wide = vec4f(0.0);
  var total = 0.0;
  let reach = select(2, 7, matId <= 1u);
  // Particles stop two grid cells before the walls: liquids are carried on up to the edge of the picture.
  let margin = select(0, i32(ceil(2.05 * cfg.gridCfg.z * f32(last.y + 1))) + 1, matId == 0u || matId >= 4u);
  let least = max(vec2i(margin), ownMap(p));
  let most = min(last - margin, ownMap(p) + vec2i(cfg.renderCfg.xy) - 1);
  for (var k = -reach; k <= reach; k++) {
    var s = textureLoad(surfaceSrcTex, clamp(p + step * k, least, most), 0);
    if (matId == 0u) {
      // Only the mass is carried on up to the walls: drops would leave streaks.
      if (abs(k) <= 1) { fine += textureLoad(surfaceSrcTex, clamp(p + step * k, vec2i(0), last), 0).r * select(0.16, 0.68, k == 0); }
      if (first) {
        let m = min(s.r * 1.8, 1.0); // water or no water: a loose splash is as full as the deep
        s = vec4f(s.r, m, length(s.gb) * m, s.a * m);
      }
    }
    var w = exp(-f32(k * k) / 13.0);
    if (matId > 1u) { w = short5[abs(k)]; }
    wide += s * w;
    total += w;
  }
  wide /= total;
  return select(wide, vec4f(fine, wide.gba), matId == 0u);
}

@compute @workgroup_size(8, 8)
fn blurSplatH(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(surfaceSrcTex))) { return; }
  textureStore(surfaceDstTex, id.xy, smoothSplat(vec2i(id.xy), vec2i(1, 0), true));
}

@compute @workgroup_size(8, 8)
fn blurSplatV(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(surfaceSrcTex))) { return; }
  textureStore(surfaceDstTex, id.xy, smoothSplat(vec2i(id.xy), vec2i(0, 1), false));
}

// Borders of the liquids, for the picture only: between the two liquids the silver share, between a liquid and
// the air the density. They are averaged along the border, never across it, so the bumps left by the particles go away and the threads keep their width. Alone, this would
// shrink the drops: every second pass gives back what the smooth shapes have lost (Taubin 1995).
fn averageBorder(id: vec3u, giveBack: f32) {
  let size = vec2i(textureDimensions(surfaceSrcTex));
  let p = vec2i(id.xy);
  if (any(p >= size)) { return; }
  let here = textureLoad(surfaceSrcTex, p, 0);
  let water = cfg.physCfg.x < 0.5;
  // Silver counts +, gold counts -. Direction of the border: the one along which this changes least around here.
  var side: array<f32, 49>;
  var low = 1000.0;
  var high = -1000.0;
  for (var k = 0; k < 49; k++) {
    let s = textureLoad(surfaceSrcTex, clamp(p + vec2i(k % 7, k / 7) - 3, vec2i(0), size - 1), 0);
    side[k] = s.g - 0.5 * s.r;
    low = min(low, side[k]);
    high = max(high, side[k]);
  }
  let air = water || here.r < 0.02 || low > -0.02 || high < 0.02;
  if (air) {
    // No second liquid here: the border with the air, if there is one.
    let level = select(0.15, AIR_EDGE, water);
    low = 1000.0;
    high = -1000.0;
    for (var k = 0; k < 49; k++) {
      let s = textureLoad(surfaceSrcTex, clamp(p + vec2i(k % 7, k / 7) - 3, vec2i(0), size - 1), 0);
      side[k] = clamp(s.r, 0.0, 2.0 * level) - level;
      low = min(low, side[k]);
      high = max(high, side[k]);
    }
    if (low > 0.0 || high < 0.0) {
      textureStore(surfaceDstTex, p, here);
      return;
    }
  }
  var xx = 0.0;
  var xy = 0.0;
  var yy = 0.0;
  for (var y = 1; y < 6; y++) {
    for (var x = 1; x < 6; x++) {
      let k = y * 7 + x;
      let d = vec2f(side[k + 1] - side[k - 1], side[k + 7] - side[k - 7]);
      let w = exp(-f32((x - 3) * (x - 3) + (y - 3) * (y - 3)) / 4.0);
      xx += w * d.x * d.x;
      xy += w * d.x * d.y;
      yy += w * d.y * d.y;
    }
  }
  let gap = sqrt((xx - yy) * (xx - yy) + 4.0 * xy * xy);
  let angle = 0.5 * atan2(2.0 * xy, xx - yy);
  let along = vec2f(-sin(angle), cos(angle));
  let clear = smoothstep(0.15, 0.6, gap / max(xx + yy, 1e-6)); // 0 where no direction stands out: tips, tiny drops
  var sum = vec2f(0.0);
  var total = 0.0;
  for (var k = -5; k <= 5; k++) {
    let uv = (vec2f(p) + 0.5 + along * f32(k)) / vec2f(size);
    sum += textureSampleLevel(surfaceSrcTex, linSampler, uv, 0.0).rg * exp(-f32(k * k) / 9.0);
    total += exp(-f32(k * k) / 9.0);
  }
  if (air) {
    // Corners and tips have no direction: they are rounded evenly.
    var round = 0.0;
    var weight = 0.0;
    for (var k = 0; k < 49; k++) {
      let d = vec2f(f32(k % 7 - 3), f32(k / 7 - 3));
      let w = exp(-dot(d, d) / 2.5);
      round += side[k] * w;
      weight += w;
    }
    let dens = max(here.r + mix(round / weight - side[24], sum.x / total - here.r, clear) * giveBack, 0.0);
    textureStore(surfaceDstTex, p, select(here * dens / max(here.r, 0.02), vec4f(dens, here.gba), water));
    return;
  }
  let share = here.g / here.r;
  let change = (sum.y / max(sum.x, 1e-4) - share) * clear;
  textureStore(surfaceDstTex, p, vec4f(here.r, here.r * clamp(share + change * giveBack, 0.0, 1.0), here.ba));
}

const AIR_EDGE: f32 = 0.2; // fine density at the edge of the water

@compute @workgroup_size(8, 8)
fn smoothBorder(@builtin(global_invocation_id) id: vec3u) { averageBorder(id, 1.0); }
@compute @workgroup_size(8, 8)
fn restoreBorder(@builtin(global_invocation_id) id: vec3u) { averageBorder(id, -1.0); }

// ---------------------------------------------------------------------------
// Volume of the two liquids (materials 4 and 5) and surface tension between them, once per frame from the
// surface map. Without the first, the particles slowly pack together and the tank empties by a third.
// With the second, the curved border pulls itself round and each liquid slowly moves back to its own side:
// thin threads gather into drops instead of turning into a mist of single particles.
// ---------------------------------------------------------------------------

// Silver share (minus one half) and density over a wide neighbourhood, at half the size of the map.
@compute @workgroup_size(8, 8)
fn gatherShare(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(surfaceDstTex);
  if (any(id.xy >= dims)) { return; }
  var sum = vec2f(0.0);
  var total = 0.0;
  for (var y = -4; y <= 4; y++) {
    for (var x = -4; x <= 4; x++) {
      let uv = (vec2f(id.xy) + 0.5 + vec2f(f32(x), f32(y))) / vec2f(dims);
      let w = exp(-f32(x * x + y * y) / 8.0);
      sum += textureSampleLevel(surfaceSrcTex, linSampler, uv, 0.0).rg * w;
      total += w;
    }
  }
  textureStore(surfaceDstTex, id.xy, vec4f(select(0.0, sum.y / max(sum.x, 1e-4) - 0.5, sum.x > 0.02), sum.x / total, 0.0, 0.0));
}

// xy = slope of the share, zw = pull of the border: curvature times slope.
@compute @workgroup_size(8, 8)
fn borderPull(@builtin(global_invocation_id) id: vec3u) {
  let dims = vec2i(textureDimensions(shareTex));
  let p = vec2i(id.xy);
  if (any(p >= dims)) { return; }
  var c: array<f32, 9>;
  for (var k = 0; k < 9; k++) {
    c[k] = textureLoad(shareTex, clamp(p + vec2i(k % 3, k / 3) - 1, vec2i(0), dims - 1), 0).r;
  }
  let n = f32(dims.y);
  let slope = vec2f(c[5] - c[3], c[7] - c[1]) * 0.5 * n;
  let xx = (c[5] - 2.0 * c[4] + c[3]) * n * n;
  let yy = (c[7] - 2.0 * c[4] + c[1]) * n * n;
  let xy = (c[8] - c[6] - c[2] + c[0]) * 0.25 * n * n;
  let dir = slope / max(length(slope), 2.0);
  let bend = xx + yy - (dir.x * dir.x * xx + 2.0 * dir.x * dir.y * xy + dir.y * dir.y * yy);
  textureStore(surfaceDstTex, id.xy, vec4f(slope, -bend * dir));
}

@compute @workgroup_size(128)
fn pullParticles(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u32(cfg.simCfg.z)) { return; }
  let pos = particlesRW[id.x].pos;
  let uv = pos * INV_ASPECT_VEC;
  let around = textureSampleLevel(shareTex, linSampler, uv, 0.0).rg;
  let share = clamp(around.r + 0.5, 0.0, 1.0);
  let pull = textureSampleLevel(surfaceSrcTex, linSampler, uv, 0.0);
  let silver = particlesRW[id.x].huePhase > 0.5;
  // Where the particles are packed, the volume each one remembers follows, and the pressure parts them again.
  let volume = particlesRW[id.x].f0.x;
  particlesRW[id.x].f0.x = mix(volume, min(volume, 1.0 / max(around.g, 0.5)), KEEP_VOLUME);
  let drift = select(-share, 1.0 - share, silver) * pull.xy * BORDER_DRIFT * cfg.tiltCfg.w;
  let cell = cfg.gridCfg.z;
  particlesRW[id.x].pos = pos + clamp(drift, vec2f(-0.3 * cell), vec2f(0.3 * cell));
  let kick = pull.zw * BORDER_TENSION * cfg.tiltCfg.w / max(particlesRW[id.x].mass, 0.1);
  particlesRW[id.x].vel += clamp(kick, vec2f(-0.08), vec2f(0.08));
}

// End of a turn: the matter takes the place where the picture shows it, and "down" is down again.
@compute @workgroup_size(128)
fn turnParticles(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u32(cfg.simCfg.z)) { return; }
  particlesRW[id.x].pos = vec2f(1.6, 2.0 * cfg.turnCfg.w) - particlesRW[id.x].pos;
  particlesRW[id.x].vel = -particlesRW[id.x].vel;
}

// Many turns would blend the coloured layers into one colour: at the start of each turn the sand takes new ones.
@compute @workgroup_size(128)
fn layerSand(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u32(cfg.simCfg.z)) { return; }
  let y = particlesRW[id.x].pos.y;
  if (isHourglass()) {
    // Each grain takes the colour of the moment when it goes through the neck: the heap below grows in layers.
    if (abs(y - cfg.turnCfg.w) < 0.025) { particlesRW[id.x].huePhase = sandHue(floor(cfg.simCfg.y / NECK_SECONDS), id.x); }
  } else if (hashU32(id.x * 61u + 7u) <= cfg.layerCfg.x) {
    particlesRW[id.x].huePhase = sandHue(floor((1.0 - y) / LAYER_HEIGHT) + 5.0 * cfg.layerCfg.y, id.x);
  }
}

// The brick wall between two crashes: the ball waits, flies, then everything goes back to its place, from the bottom up.
@compute @workgroup_size(128)
fn tendWall(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(cfg.simCfg.z)) { return; }
  let ball = isBall(i);
  let action = u32(cfg.wallCfg.y + 0.5);
  if (action <= 2u && !ball) { return; }
  let home = select(wallHome(i), snowHome(i), isSnow());
  var p = particlesRW[i];
  var left = 0.0; // share of the way back that is still ahead
  if (action == 3u) {
    let start = select(0.55 * (1.0 - home.y) + 0.12 * hashU32(i * 17u + 3u), 0.0, ball);
    let x = clamp((cfg.wallCfg.zw - start) / 0.45, vec2f(0.0), vec2f(1.0));
    let ahead = (1.0 - x) * (1.0 - x) * (1.0 + 2.0 * x);
    if (x.y <= 0.0) { p.vel = vec2f(0.0); particlesRW[i] = p; return; }
    left = ahead.y / max(ahead.x, 1e-6);
  }
  p.pos = mix(home.xy, p.pos, left);
  p.vel = select(vec2f(0.0), vec2f(3.4, -0.35), action == 2u);
  p.c0 = vec2f(0.0);
  p.c1 = vec2f(0.0);
  p.f0 = vec2f(1.0, 0.0);
  p.f1 = vec2f(0.0, 1.0);
  p.huePhase = home.z;
  p.jp = home.w;
  p.mass = select(1.0, BALL_MASS, ball);
  particlesRW[i] = p;
}

// Dust and push for the fluid: what the grains raised, and how the fast ones drag the air.
@compute @workgroup_size(128)
fn raiseDust(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u32(cfg.simCfg.z)) { return; }
  let p = particlesRW[id.x];
  let cell = vec2u(clamp(p.pos * INV_ASPECT_VEC, vec2f(0.0), vec2f(0.9999)) * vec2f(DUST_MAP));
  let at = (cell.y * DUST_MAP.x + cell.x) * 3u;
  // For the same tank, the effect does not depend on the number of grains.
  let share = 65536.0 / cfg.simCfg.z;
  let drag = p.vel * share * (0.05 + 0.5 * min(p.dust, 1.0));
  atomicAdd(&splatAtomic[at], i32(round(clamp(drag.x, -8.0, 8.0) * SPLAT_SCALE)));
  atomicAdd(&splatAtomic[at + 1u], i32(round(clamp(drag.y, -8.0, 8.0) * SPLAT_SCALE)));
  if (p.dust > 0.0) {
    atomicAdd(&splatAtomic[at + 2u], i32(round(min(p.dust * share, 8.0) * SPLAT_SCALE)));
    particlesRW[id.x].dust = 0.0;
  }
}

@compute @workgroup_size(8, 8)
fn gatherDust(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= DUST_MAP)) { return; }
  let at = (id.y * DUST_MAP.x + id.x) * 3u;
  let s = vec3f(f32(atomicExchange(&splatAtomic[at], 0)), f32(atomicExchange(&splatAtomic[at + 1u], 0)), f32(atomicExchange(&splatAtomic[at + 2u], 0))) * INV_SPLAT_SCALE;
  let push = s.xy * 30.0;
  textureStore(surfaceDstTex, id.xy, vec4f(push * min(1.0, 14.0 / max(length(push), 1e-4)), min(s.z * cfg.aimCfg.w * 0.5, 3.0), 0.0));
}

const DUST_MAP: vec2u = vec2u(${DUST_SIZE});

fn sandHue(layer: f32, i: u32) -> f32 {
  return fract(layer * 0.381966 + (hashU32(i * 733u + 47u) - 0.5) * 0.05 + 0.08);
}

const NECK_SECONDS: f32 = 2.4;

const LAYER_HEIGHT: f32 = 0.06;
const KEEP_VOLUME: f32 = 0.4;
const BORDER_DRIFT: f32 = 0.0016;
const BORDER_TENSION: f32 = 0.0002;

// ---------------------------------------------------------------------------
// 2.5D Free-Surface Liquid Renderer (Material 0: Eau libre)
// ---------------------------------------------------------------------------

// The turning tank: from the picture to the tank and back.
fn toTank(v: vec2f) -> vec2f {
  let c = cfg.turnCfg.xy;
  return vec2f(c.x * v.x + c.y * v.y, c.x * v.y - c.y * v.x);
}
fn toPicture(v: vec2f) -> vec2f {
  let c = cfg.turnCfg.xy;
  return vec2f(c.x * v.x - c.y * v.y, c.x * v.y + c.y * v.x);
}
fn intoTank(uv: vec2f) -> vec2f {
  let middle = vec2f(0.5, cfg.turnCfg.w);
  return toTank((uv - middle) * ASPECT_VEC * cfg.turnCfg.z) * INV_ASPECT_VEC + middle;
}
fn outOfTank(uv: vec2f) -> vec2f {
  let middle = vec2f(0.5, cfg.turnCfg.w);
  return toPicture((uv - middle) * ASPECT_VEC / cfg.turnCfg.z) * INV_ASPECT_VEC + middle;
}

// Glass of the tank, seen only while it turns: x = distance to the wall (negative outside the tank), y = how visible.
fn tankGlass(inside: vec2f) -> vec2f {
  let wall = (0.5 - abs(inside - vec2f(0.5, cfg.turnCfg.w)) - vec2f(0.0, cfg.turnCfg.w - 0.5)) * ASPECT_VEC;
  let off = min(wall.x, wall.y);
  let line = 0.0022 * cfg.turnCfg.z;
  return vec2f(off, smoothstep(-2.0 * line, -line, off) * smoothstep(1.0, 1.3, cfg.turnCfg.z));
}
const GLASS: vec3f = vec3f(0.30, 0.33, 0.38);

struct WaterVert {
  @builtin(position) clipPos: vec4f,
  @location(0) screenUv: vec2f,
}

@vertex
fn vertWater(@builtin(vertex_index) vIdx: u32) -> WaterVert {
  let pts = array<vec2f, 3>(
    vec2f(-1.0, -1.0),
    vec2f(3.0, -1.0),
    vec2f(-1.0, 3.0)
  );
  let p = pts[vIdx];
  return WaterVert(vec4f(p, 0.0, 1.0), vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5));
}

fn ggxSpec(ndoth: f32, rough: f32) -> f32 {
  let a = rough * rough;
  let a2 = a * a;
  let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
  return a2 / max(3.14159265 * denom * denom, 1e-4);
}

// Smooth reading of the surface map (cubic B-spline in 4 bilinear readings): no visible cell on a large screen.
fn surfaceAt(uv: vec2f) -> vec4f { return bodyAt(uv, 0); }
fn bodyAt(uv: vec2f, body: i32) -> vec4f {
  let size = cfg.renderCfg.xy * vec2f(1.0, cfg.shadeCfg.z);
  let p = clamp(uv, vec2f(0.0), vec2f(1.0)) * cfg.renderCfg.xy - 0.5 + vec2f(0.0, f32(body) * cfg.renderCfg.y);
  let base = floor(p);
  let f = p - base;
  let g = 1.0 - f;
  let w0 = g * g * g / 6.0;
  let w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  let w3 = f * f * f / 6.0;
  let a = w0 + w1;
  let b = 1.0 - a;
  let lo = (base - 0.5 + w1 / a) / size;
  let hi = (base + 1.5 + w3 / b) / size;
  return a.y * (a.x * textureSampleLevel(surfaceSrcTex, linSampler, lo, 0.0)
              + b.x * textureSampleLevel(surfaceSrcTex, linSampler, vec2f(hi.x, lo.y), 0.0))
       + b.y * (a.x * textureSampleLevel(surfaceSrcTex, linSampler, vec2f(lo.x, hi.y), 0.0)
              + b.x * textureSampleLevel(surfaceSrcTex, linSampler, hi, 0.0));
}

// Positive in the water: the fine density draws the jets and the drops, the wide one fills the mass.
fn waterEdge(s: vec4f) -> f32 { return max(s.r - AIR_EDGE, (s.g - 0.5) * 2.2); }

// Direction of the water here, from the grid, and its speed, from the map.
fn flowAt(q: vec2f, speed: f32) -> vec2f {
  let size = vec2i(cfg.gridCfg.xy);
  let at = q * cfg.gridCfg.w;
  let c = vec2i(floor(at));
  let f = fract(at);
  var sum = vec2f(0.0);
  for (var k = 0; k < 4; k++) {
    let o = vec2i(k & 1, k >> 1);
    let n = clamp(c + o, vec2i(0), size - 1);
    let w = select(1.0 - f, f, o == vec2i(1));
    sum += gridVelRO[n.y * size.x + n.x].xy * w.x * w.y;
  }
  return sum * min(speed / max(length(sum), 1e-3), 1.0);
}

fn slopeNoise(q: vec2f) -> f32 {
  let i = floor(q);
  let f = q - i;
  let s = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  var g: array<f32, 4>;
  for (var c = 0u; c < 4u; c++) {
    let o = vec2f(f32(c & 1u), f32(c >> 1u));
    let k = vec2u(vec2i(i + o) + 4096);
    let a = 6.2831853 * hashU32(k.x * 1973u + k.y * 9277u);
    g[c] = dot(vec2f(cos(a), sin(a)), f - o);
  }
  return mix(mix(g[0], g[1], s.x), mix(g[2], g[3], s.x), s.y);
}

// Ripples carried by the current: two layers that fade in and out, so that none is stretched for long.
fn flowRipples(p: vec2f, v: vec2f) -> f32 {
  var sum = 0.0;
  for (var layer = 0; layer < 2; layer++) {
    let t = cfg.simCfg.y / 0.6 + 0.5 * f32(layer);
    let phase = fract(t);
    let s = (p - v * (phase - 0.5) * 0.6) * 19.0 + vec2f(floor(t) * 7.31 % 97.0, f32(layer) * 19.7);
    sum += (1.0 - abs(2.0 * phase - 1.0)) * (slopeNoise(s) + 0.45 * slopeNoise(vec2f(0.8 * s.x - 0.6 * s.y, 0.6 * s.x + 0.8 * s.y) * 2.1));
  }
  return sum * (0.22 + 0.78 * smoothstep(0.05, 0.7, length(v)));
}

// Fine noise carried by the current, for the foam.
fn foamLace(p: vec2f, v: vec2f) -> f32 {
  var sum = 0.0;
  for (var layer = 0; layer < 2; layer++) {
    let t = cfg.simCfg.y / 0.22 + 0.5 * f32(layer);
    let phase = fract(t);
    let s = (p - v * (phase - 0.5) * 0.22) * 78.0 + vec2f(floor(t) * 5.17 % 83.0, f32(layer) * 31.1);
    sum += (1.0 - abs(2.0 * phase - 1.0)) * (slopeNoise(s) + 0.6 * slopeNoise(vec2f(0.8 * s.x - 0.6 * s.y, 0.6 * s.x + 0.8 * s.y) * 2.3));
  }
  return sum;
}

// Web of light that a moving surface throws on a wall: bright seams between cells that drift.
fn lightWeb(p: vec2f, sharp: f32) -> f32 {
  let t = cfg.simCfg.y;
  var sum = 0.0;
  for (var layer = 0; layer < 2; layer++) {
    let big = 1.0 + 0.9 * f32(layer);
    let w = p * big + f32(layer) * 11.3;
    let q = w + 0.22 * vec2f(sin(w.y * 2.3 + t * 0.9) + 0.5 * sin(w.y * 4.9 - t * 1.1), sin(w.x * 1.9 - t * 0.8) + 0.5 * sin(w.x * 5.3 + t));
    let c = floor(q);
    var first = 8.0;
    var second = 8.0;
    for (var k = 0; k < 9; k++) {
      let o = vec2f(f32(k % 3 - 1), f32(k / 3 - 1));
      let n = vec2u(vec2i(c + o) + 4096);
      let h = hashU32(n.x * 1973u + n.y * 9277u + u32(layer) * 131u) * 6.2831853;
      let d = length(c + o + 0.5 + 0.40 * vec2f(sin(h + t * 0.75), cos(h * 1.7 + t * 0.65)) - q);
      second = min(second, max(first, d));
      first = min(first, d);
    }
    let seam = second - first;
    sum += (exp(-seam * 15.0 * sharp) * 1.1 * sharp + exp(-seam * 4.0) * 0.35) * (0.3 + first) * (1.0 - 0.62 * f32(layer));
  }
  // The light gathers here and there, and leaves calmer places between.
  return sum * (0.35 + 1.3 * valueNoise(p * 0.45 + vec2f(t * 0.11, 40.0 - t * 0.07)));
}

// Wall of the pool: small glazed tiles. xyz = colour under a white light.
fn poolTiles(q: vec2f, px: f32) -> vec3f {
  let middle = vec2f(0.8, cfg.turnCfg.w);
  let side = select(-1.0, 1.0, q.x >= middle.x); // the same after half a turn of the tank
  let t = (q - middle) * side / 0.064;
  let cell = floor(t);
  let n = vec2u(vec2i(cell) + 4096);
  let tone = hashU32(n.x * 1973u + n.y * 9277u);
  let off = abs(fract(t) - 0.5);
  let edge = max(px / 0.064, 0.012);
  let joint = 0.6 * smoothstep(0.478 - edge, 0.478 + edge, max(off.x, off.y));
  let bevel = smoothstep(0.38, 0.47, max(off.x, off.y));
  let tile = mix(vec3f(0.40, 0.50, 0.56), vec3f(0.56, 0.66, 0.70), tone) * (1.0 - 0.14 * bevel);
  return mix(tile, vec3f(0.16, 0.20, 0.23), joint);
}

// Surface map of the water: r = fine density (drops, spray), g = wide density (the mass of water),
// b = speed, a = foam. b and a are weighted by the wide density.
@fragment
fn fragWater(v: WaterVert) -> @location(0) vec4f {
  let aspect = cfg.viewCfg.x / max(cfg.viewCfg.y, 1.0);
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
  // Always anchor the floor (y = 1) to the bottom edge of the viewport (ultrawide 21:9 / 32:9 safe!).
  let shift = vec2f(0.0, (1.0 - scale.y) * 0.5);
  let uv = (v.screenUv - 0.5) * scale + 0.5 + shift;

  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4f(0.0);
  }
  if (cfg.boundsCfg.y > 0.5 && sampleSolidUv(uv).g <= 0.0) {
    return vec4f(0.0);
  }

  let inside = intoTank(uv);
  if (cfg.turnCfg.z > 1.0 && !isHourglass()) {
    let glass = tankGlass(inside);
    if (glass.x < 0.0) { return vec4f(GLASS, glass.y); }
  }
  // Particles stop short of the walls: the thin band in front of them is stretched up to the glass.
  let gap = select(2.05 * cfg.gridCfg.z * INV_ASPECT_VEC + 0.5 / cfg.renderCfg.xy, vec2f(0.0), isHourglass());
  let place = inside + max(gap - inside / 3.0, vec2f(0.0)) - max(gap - (1.0 - inside) / 3.0, vec2f(0.0));
  let s = surfaceAt(place);

  let room = cfg.roomCfg.x;
  let tW = cfg.simCfg.y;
  let q = inside * ASPECT_VEC;
  let px = scale.y * cfg.turnCfg.z / cfg.viewCfg.y; // one pixel
  let sunUv = (cfg.dropCfg.xy - 0.5) * scale + 0.5 + shift;
  let toSun = (sunUv - uv) * ASPECT_VEC;
  let lamp = 1.0 / (1.0 + dot(toSun, toSun) * 5.0);
  let phase = cfg.boundsCfg.w;
  let down = toTank(vec2f(0.0, 1.0)) * INV_ASPECT_VEC;
  let show = clamp(cfg.optCfg.x, 0.25, 2.2);
  let vivid = clamp(cfg.renderCfg.w, 0.0, 2.0);

  let shallowCol = mix(vec3f(0.16, 0.74, 0.82), samplePalette(0.28 + phase), 0.45);
  let deepCol = mix(vec3f(0.006, 0.07, 0.17), samplePalette(0.06 + phase) * 0.35, 0.35);

  // The dry wall, and the light that the water sends back on it.
  var dry = vec3f(0.0);
  if (room > 0.0) {
    var back = 0.0;
    var open = 1.0;
    for (var k = 0; k < 12; k++) {
      let d = 0.012 + 0.030 * f32(k);
      let at = inside + down * d;
      if (at.y > 1.0) { break; }
      let here = clamp(textureSampleLevel(surfaceSrcTex, linSampler, at, 0.0).g * 1.6, 0.0, 1.0);
      back += open * here * exp(-d * 5.5);
      open *= 1.0 - here;
    }
    let web = lightWeb(q * vec2f(5.0, 8.5), 0.45);
    dry = poolTiles(q, px) * (vec3f(0.16, 0.20, 0.25) * (0.20 + 1.5 * lamp) + shallowCol * back * (0.05 + 0.62 * web)) * room;
  }

  let texel = 1.5 / cfg.renderCfg.xy;
  let east = surfaceAt(place + vec2f(texel.x, 0.0));
  let west = surfaceAt(place - vec2f(texel.x, 0.0));
  let south = surfaceAt(place + vec2f(0.0, texel.y));
  let north = surfaceAt(place - vec2f(0.0, texel.y));
  // One edge for the mass, the jets and the drops, as sharp as the screen allows.
  let edge = waterEdge(s);
  let steep = length(vec2f(waterEdge(east) - waterEdge(west), waterEdge(south) - waterEdge(north))) / 3.0;
  let soft = clamp(steep * 1.1 * cfg.renderCfg.y * px, 0.015, 0.12);
  let cover = smoothstep(-soft, soft, edge);

  // Top of the water behind the front edge: the tank is seen from slightly above.
  let reach = 0.020;
  let under = surfaceAt(place + down * reach);
  let top = (1.0 - cover) * smoothstep(0.50, 0.60, under.g) * step(0.001, room);

  var rgb = vec3f(0.0);
  if (cover > 0.004) {
    let speed = s.b / max(s.g, 0.05);
    let churn = s.a / max(s.g, 0.05);
    let spray = 1.0 - smoothstep(0.20, 0.42, s.g);

    // Water crossed by the light before it reaches this point.
    let slant = clamp((sunUv.x - uv.x) * 0.45, -0.35, 0.35);
    var crossed = 0.0;
    for (var k = 0; k < 14; k++) {
      let d = 0.012 + 0.036 * f32(k);
      let at = inside + toTank(vec2f(slant, -1.0)) * INV_ASPECT_VEC * d;
      if (at.y < 0.0) { break; }
      crossed += min(textureSampleLevel(surfaceSrcTex, linSampler, at, 0.0).g, 1.1) * 0.036;
    }
    let light = exp(-crossed * vec3f(5.6, 2.5, 2.1));
    let thick = smoothstep(0.30, 0.95, s.g);

    // Relief: the round edge of the mass and the drops, and ripples that follow the current.
    let wide = vec2f(east.g - west.g, south.g - north.g);
    let fine = vec2f(east.r - west.r, south.r - north.r);
    let round = mix(fine * 0.9, wide * 2.6 * (1.0 - smoothstep(0.55, 0.95, s.g)), smoothstep(0.25, 0.5, s.g));
    let flow = flowAt(q, speed);
    let h0 = flowRipples(q, flow);
    let wave = vec2f(flowRipples(q + vec2f(0.0024, 0.0), flow) - h0, flowRipples(q + vec2f(0.0, 0.0024), flow) - h0) / 0.0024;
    let n = normalize(vec3f(-toPicture(round) * 2.0 - wave * 0.020 * thick, 1.0));

    // The wall through the water: bent, tinted, with the web of light on it.
    let bent = q + toPicture(round) * 0.05 + wave * 0.00030 * thick;
    let web = lightWeb(bent * vec2f(7.0, 8.0) + vec2f(slant * 3.0, 0.0), 0.72);
    let ray = (uv.x + slant * INV_ASPECT_VEC.x * uv.y) * 46.0;
    let shafts = 0.5 + 0.5 * sin(ray + 1.7 * sin(ray * 0.37 + tW * 0.55)) * sin(ray * 0.61 - tW * 0.42 + 2.0);
    let clear = vec3f(0.34, 0.86, 0.95) * mix(vec3f(1.0), shallowCol / max(max(shallowCol.r, shallowCol.g), shallowCol.b), 0.7);
    let wall = poolTiles(bent, px) * mix(vec3f(1.0), clear, 0.35 + 0.65 * thick) * light * (0.66 + 1.95 * web * exp(-crossed * 1.2) + 0.9 * lamp);
    let haze = mix(deepCol, shallowCol, light) * (0.30 + 0.45 * shafts * exp(-crossed * 3.0) * smoothstep(0.0, 0.07, crossed)) * thick;
    let plain = mix(deepCol, shallowCol, light) * (0.72 + 0.5 * web * exp(-crossed * 4.0) * thick);
    rgb = mix(plain, wall * 1.25 + haze, min(room, 1.0));

    // Light on the edges and on the drops.
    let lightDir = normalize(vec3f(toSun, 0.58));
    let halfVec = normalize(lightDir + vec3f(0.0, 0.0, 1.0));
    let tilt = 1.0 - n.z;
    let spec = min(ggxSpec(max(dot(n, halfVec), 0.0), 0.20) * 0.05, 1.6) * smoothstep(0.03, 0.25, tilt);
    let sky = vec3f(0.78, 0.95, 1.0);
    rgb += sky * smoothstep(0.05, 0.6, tilt) * (0.10 + 0.45 * max(-n.y, 0.0)) * (0.4 + 0.6 * lamp) + vec3f(1.0, 0.99, 0.96) * spec;

    // Foam: air caught by the breaking water, torn into lace as it grows old.
    let lace = clamp(0.5 + 1.0 * foamLace(q, flow), 0.0, 1.0);
    let foam = smoothstep(0.06, 0.62, churn * (0.25 + 1.25 * lace)) * (0.35 + 0.65 * lace) * (1.0 - 0.5 * spray);
    let mist = spray * smoothstep(0.8, 2.2, speed) * 0.30;
    let froth = mix(shallowCol, vec3f(0.70, 0.92, 1.0), 0.65) * (1.45 + 0.75 * lamp + 0.35 * max(-n.y, 0.0)) * (0.50 + 0.50 * light.b);
    rgb = mix(rgb, froth, clamp(max(foam, mist), 0.0, 0.88));

    // The front edge: a thin bright line over a thin dark one.
    let depth = edge / max(steep * cfg.renderCfg.y, 1e-3);
    let line = smoothstep(0.0055, 0.0015, depth) * smoothstep(0.3, 0.9, -n.y * 2.0);
    rgb = mix(rgb, mix(shallowCol, sky, 0.6) * (1.5 + 0.9 * lamp), line * 0.65);
  }

  if (top > 0.004) {
    // Seen at a low angle: a mirror of the lamp, broken by the waves.
    let glint = slopeNoise(vec2f(q.x * 11.0 + tW * 0.3, tW * 0.8 + q.y * 40.0)) + 0.5 * slopeNoise(vec2f(q.x * 37.0, q.y * 110.0 - tW * 1.5));
    let sheet = shallowCol * (0.45 + 0.5 * lamp) + vec3f(0.9, 0.98, 1.0) * smoothstep(-0.25, 0.75, glint) * (0.25 + 0.8 * lamp);
    dry = mix(dry, sheet * room, top * 0.85);
  }

  let opaque = cover * clamp(cfg.optCfg.z, 0.0, 1.0);
  // The wall is light added to what is already there, so that ink and photos stay visible on it.
  let least = select(0.0, 0.02, room > 0.0);
  let alpha = max(opaque, least);
  var all = rgb * opaque + dry * (1.0 - cover);
  all = mix(vec3f(dot(all, vec3f(0.2126, 0.7152, 0.0722))), all, vivid) * show;
  return vec4f(max(all, vec3f(0.0)) / max(alpha, 1e-4), alpha);
}

// ---------------------------------------------------------------------------
// Jelly (material 1): clear bodies that the light goes through. One map per body: r = cover (edge at 0.5),
// g = colour and b = stretch (both weighted by r), a = thickness.
// ---------------------------------------------------------------------------

// Height of the surface above the middle of the body.
fn jellyHeight(s: vec4f) -> f32 {
  let t = clamp((s.r - 0.45) / 0.5, 0.0, 1.0);
  return 0.022 * sqrt(1.0 - (1.0 - t) * (1.0 - t)) + 0.10 * smoothstep(0.35, 1.05, s.a);
}

// What a thickness of 1 takes from the light. The strongest part of the colour goes through nearly freely, so a dark
// colour gives a deep jelly and never a black one.
fn jellyInk(s: vec4f) -> vec3f {
  let hue = samplePalette(s.g / max(s.r, 0.02) + cfg.boundsCfg.w);
  let clear = (hue + 0.004) / (max(hue.r, max(hue.g, hue.b)) + 0.004);
  let ink = -log(clamp(clear, vec3f(0.03), vec3f(0.97)));
  // A pale colour is made stronger, and the jelly is paler where it is stretched.
  return ink * clamp(1.6 / max(ink.r, max(ink.g, ink.b)), 1.0, 2.5) / (1.0 + 0.8 * s.b / max(s.r, 0.02));
}

fn bodyFast(uv: vec2f, body: i32) -> vec4f {
  let at = vec2f(uv.x, (clamp(uv.y, 0.003, 0.997) + f32(body)) / cfg.shadeCfg.z);
  return textureSampleLevel(surfaceSrcTex, linSampler, at, 0.0);
}

@fragment
fn fragJelly(v: WaterVert) -> @location(0) vec4f {
  let scale = pictureScale();
  let shift = vec2f(0.0, (1.0 - scale.y) * 0.5);
  let uv = (v.screenUv - 0.5) * scale + 0.5 + shift;
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)) || (cfg.boundsCfg.y > 0.5 && sampleSolidUv(uv).g <= 0.0)) {
    return vec4f(0.0);
  }
  let inside = intoTank(uv);
  if (cfg.turnCfg.z > 1.0) {
    let glass = tankGlass(inside);
    if (glass.x < 0.0) { return vec4f(GLASS, glass.y); }
  }
  // Particles stop short of the walls: the thin band in front of them is stretched up to the glass.
  let gap = 2.05 * cfg.gridCfg.z * INV_ASPECT_VEC + 1.5 / cfg.renderCfg.xy;
  let place = inside + max(gap - inside / 3.0, vec2f(0.0)) - max(gap - (1.0 - inside) / 3.0, vec2f(0.0));

  var maps: array<vec4f, ${JELLY_BODIES}>;
  for (var b = 0; b < ${JELLY_BODIES}; b++) {
    if (bodyFast(place, b).r > 0.2) { maps[b] = bodyAt(place, b); }
  }
  let sunUv = (cfg.dropCfg.xy - 0.5) * scale + 0.5 + shift;
  let toSun = vec2f((sunUv.x - uv.x) * 1.6, sunUv.y - uv.y);
  let lightDir = normalize(vec3f(toSun, 0.55));
  let toward = toTank(toSun / max(length(toSun), 1e-4)) * INV_ASPECT_VEC;
  let texel = 1.0 / cfg.renderCfg.xy;
  var sum = vec4f(0.0);
  for (var b = 0; b < ${JELLY_BODIES}; b++) {
    let s = maps[b];
    if (s.r < 0.3) { continue; }
    let east = bodyAt(place + vec2f(texel.x, 0.0), b);
    let west = bodyAt(place - vec2f(texel.x, 0.0), b);
    let south = bodyAt(place + vec2f(0.0, texel.y), b);
    let north = bodyAt(place - vec2f(0.0, texel.y), b);
    // As sharp as the screen allows. Where two bodies overlap, the fuller one is in front.
    var edge = s.r - 0.5;
    for (var o = 0; o < ${JELLY_BODIES}; o++) { if (o != b) { edge = min(edge, 0.5 * (s.r - maps[o].r)); } }
    let steep = length(vec2f(east.r - west.r, south.r - north.r)) * 0.5;
    let soft = clamp(steep * 0.8 * cfg.renderCfg.y * cfg.turnCfg.z * scale.y / cfg.viewCfg.y, 0.004, 0.2);
    let cover = smoothstep(-soft, soft, edge);
    if (cover < 0.004) { continue; }

    let height = jellyHeight(s);
    let slope = vec2f(jellyHeight(east) - jellyHeight(west), jellyHeight(south) - jellyHeight(north)) * 0.5 * cfg.renderCfg.y;
    let n = normalize(vec3f(-toPicture(slope), 1.0));
    let ink = jellyInk(s);

    // Light from the sun: each body on its way keeps a part of it.
    var kept = vec3f(0.0);
    for (var k = 0; k < 12; k++) {
      let q = place + toward * (0.010 + 0.028 * f32(k));
      if (any(q < vec2f(0.0)) || any(q > vec2f(1.0))) { break; }
      for (var o = 0; o < ${JELLY_BODIES}; o++) {
        let m = bodyFast(q, o);
        if (m.a > 0.1) { kept += select(jellyInk(m) * 0.4, ink, o == b) * smoothstep(0.1, 0.9, m.a) * 0.028; }
      }
    }
    let sun = exp(-kept * 3.2);

    // The light bends when it goes in, and gathers on the side away from the sun.
    let away = clamp(-dot(n.xy, lightDir.xy) * 1.5, 0.0, 1.0);
    let lit = max(dot(n, lightDir), 0.0);
    // In the shade, a jelly gets deeper in colour before it gets dark.
    let shade = 1.0 - lit * dot(sun, vec3f(0.333));
    let through = exp(-ink * (0.08 + 3.4 * height + 0.45 * shade));
    var rgb = through * (0.34 + 0.80 * lit) * mix(vec3f(1.0), sun, 0.5) + sun * exp(-ink * 0.35) * away * away * 0.9;

    // Reflections: a window near the sun, the sky from above, more at grazing angles.
    let r = reflect(vec3f(0.0, 0.0, -1.0), n);
    let side = normalize(cross(lightDir, vec3f(0.0, 1.0, 0.0)));
    let up = cross(side, lightDir);
    let window = abs(vec2f(dot(r, side), dot(r, up)));
    let pane = smoothstep(0.21, 0.15, window.x) * smoothstep(0.16, 0.10, window.y) * step(0.0, dot(r, lightDir));
    let fresnel = 0.04 + 0.96 * pow(1.0 - n.z, 4.0);
    rgb += vec3f(1.0, 0.98, 0.95) * pane * 0.75 + mix(vec3f(0.80, 0.88, 1.0), through, 0.5) * fresnel * 0.3 * max(-n.y, 0.0);
    let clearness = 0.25 * dot(through, vec3f(0.333)) * (1.0 - pane);
    let solid = cover * (1.0 - clearness);
    sum += vec4f(rgb * solid, solid);
  }
  if (sum.a < 0.99) {
    // Behind the bodies: the light that went through them falls there, on the side away from the sun.
    var glow = vec3f(0.0);
    for (var k = 0; k < 9; k++) {
      let d = 0.012 + 0.022 * f32(k);
      for (var o = 0; o < ${JELLY_BODIES}; o++) {
        let m = bodyFast(clamp(place + toward * d, vec2f(0.0), vec2f(1.0)), o);
        if (m.a > 0.02) { glow += exp(-jellyInk(m) * 0.5) * m.a * exp(-d * 11.0); }
      }
    }
    let bright = max(glow.r, max(glow.g, glow.b));
    let veil = (1.0 - exp(-bright * 0.07)) * (1.0 - min(sum.a, 1.0));
    sum += vec4f(glow / max(bright, 1e-4) * veil, veil);
  }
  if (sum.a <= 0.0) { return vec4f(0.0); }
  var rgb = sum.rgb / sum.a;
  let luma = dot(rgb, vec3f(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3f(luma), rgb, clamp(cfg.renderCfg.w, 0.0, 2.0)) * clamp(cfg.optCfg.x, 0.25, 2.2);
  return vec4f(max(rgb, vec3f(0.0)), min(sum.a, 1.0) * clamp(cfg.optCfg.z, 0.0, 1.0));
}

// ---------------------------------------------------------------------------
// Instanced 2.5D Shaded Grain Renderer (Materials 2=Sable, 3=Neige)
// ---------------------------------------------------------------------------

struct GrainVert {
  @builtin(position) clipPos: vec4f,
  @location(0) localUv: vec2f,
  @location(1) baseColor: vec4f,
  @location(2) macroNormal: vec3f,
  @location(3) lightVec: vec3f,
  @location(4) shadeInfo: vec4f, // sunShadow, material (6 = the ball), sparkleSeed, strain
  @location(5) veil: f32,
  @location(6) @interpolate(flat) rise: vec2f, // height of the centre and radius, in pixels
}

struct HeightVert {
  @builtin(position) clipPos: vec4f,
  @location(0) localUv: vec2f,
  @location(1) @interpolate(flat) rise: vec2f,
}

// Size of the tank's picture (1 = the whole canvas).
fn pictureScale() -> vec2f {
  let aspect = cfg.viewCfg.x / max(cfg.viewCfg.y, 1.0);
  return min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
}

fn grainRadius(i: u32) -> f32 {
  let matId = u32(cfg.physCfg.x + 0.5);
  let jitterSize = 0.78 + 0.44 * hashU32(i * 53u + 19u);
  var matRadiusScale = 1.0;
  if (matId == 2u) {
    matRadiusScale = 0.88; // Crisp sand grains
  } else if (matId == 3u) {
    matRadiusScale = 1.08; // Fluffy snow flakes
  }
  return max(cfg.renderCfg.z * matRadiusScale * jitterSize / cfg.turnCfg.z, 1.6);
}

// The tank is flat, its grains are not all at the same depth: height of the centre of a grain, in pixels.
fn grainHeight(i: u32, tone: f32, strength: f32) -> f32 {
  let r = cfg.renderCfg.z / cfg.turnCfg.z;
  if (isBall(i)) {
    let off = ballOffset(i);
    return 9.0 * r + sqrt(max(${(BALL.radius ** 2).toFixed(6)} - dot(off, off), 0.0)) * cfg.viewCfg.y / pictureScale().y;
  }
  let own = hashU32(i * 31u + 7u) * r;
  // The bricks stand out from the mortar, each one a little more or less.
  if (isWall()) { return own * 1.2 + select(0.0, (2.0 + 5.0 * fract(tone * 7.31)) * r, tone >= 0.0); }
  // Broken snow lies deeper than the blocks: the cracks show.
  if (isSnow()) { return own * 1.5 + 5.0 * r * smoothstep(0.02, 0.18, strength) + select(0.0, 3.0 * r, tone < -0.5); }
  return own * 3.0;
}

fn grainCorner(vIdx: u32) -> vec2f {
  let corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  return corners[vIdx % 6u];
}

fn grainClip(uv: vec2f, offsetPx: vec2f) -> vec4f {
  let scale = pictureScale();
  let px = uv + offsetPx * scale / max(cfg.viewCfg.xy, vec2f(1.0));
  return vec4f((px - 0.5 - vec2f(0.0, (1.0 - scale.y) * 0.5)) * vec2f(2.0, -2.0) / scale, 0.0, 1.0);
}

@vertex
fn vertHeight(@builtin(vertex_index) vIdx: u32, @builtin(instance_index) iIdx: u32) -> HeightVert {
  let p = particlesRO[iIdx];
  let corner = grainCorner(vIdx);
  let rise = vec2f(grainHeight(iIdx, p.huePhase, p.jp), grainRadius(iIdx));
  return HeightVert(grainClip(outOfTank(clamp(p.pos * INV_ASPECT_VEC, vec2f(0.0), vec2f(1.0))), corner * rise.y), corner, rise);
}

// The soft edge of a grain does not count: what is behind it must stay visible.
@fragment
fn fragHeight(g: HeightVert) -> @location(0) vec4f {
  let r2 = dot(g.localUv, g.localUv);
  if (r2 > 0.72) { discard; }
  return vec4f(g.rise.x + g.rise.y * sqrt(1.0 - r2), 0.0, 0.0, 0.0);
}

fn heightAt(px: vec2f) -> f32 {
  return textureLoad(heightTex, clamp(vec2i(px), vec2i(0), vec2i(textureDimensions(heightTex)) - 1), 0).r;
}

// Share of the light that reaches this point (x), and how open its surroundings are (y).
fn grainLight(at: vec2f, height: f32, r: f32, lightDir: vec3f) -> vec2f {
  let flatLen = max(length(lightDir.xy), 1e-3);
  let dir = lightDir.xy / flatLen;
  let slope = max(lightDir.z / flatLen, 0.3);
  let jitter = fract(52.9829189 * fract(dot(at, vec2f(0.06711056, 0.00583715))));
  var hidden = 0.0;
  var t = r * (0.5 + 0.35 * jitter);
  for (var k = 0; k < 14; k++) {
    let over = heightAt(at + dir * t) - (height + 0.3 * r + slope * t);
    hidden = max(hidden, clamp(over / (0.5 * r + 0.12 * t), 0.0, 1.0));
    t *= 1.34;
  }
  var closed = 0.0;
  for (var k = 0; k < 6; k++) {
    let a = (f32(k) + jitter) * 1.0471976;
    closed += clamp((heightAt(at + vec2f(cos(a), sin(a)) * r * 1.7) - height) / (2.5 * r), 0.0, 1.0);
  }
  return vec2f(1.0 - hidden, 1.0 - closed / 6.0);
}

@vertex
fn vertGrain(@builtin(vertex_index) vIdx: u32, @builtin(instance_index) iIdx: u32) -> GrainVert {
  let p = particlesRO[iIdx];
  let corner = grainCorner(vIdx);

  let place = clamp(p.pos * INV_ASPECT_VEC, vec2f(0.0), vec2f(1.0));
  let uv = outOfTank(place);
  let scale = pictureScale();
  let shift = vec2f(0.0, (1.0 - scale.y) * 0.5);
  let matId = u32(cfg.physCfg.x + 0.5);
  let radPx = grainRadius(iIdx);

  // Read smoothed 320x200 density/height grid for macro 2.5D normals & self-shadowing.
  let texel = 1.4 / cfg.renderCfg.xy;
  let dC = textureSampleLevel(surfaceSrcTex, linSampler, place, 0.0).r;
  let dL = textureSampleLevel(surfaceSrcTex, linSampler, clamp(place - vec2f(texel.x, 0.0), vec2f(0.0), vec2f(1.0)), 0.0).r;
  let dR = textureSampleLevel(surfaceSrcTex, linSampler, clamp(place + vec2f(texel.x, 0.0), vec2f(0.0), vec2f(1.0)), 0.0).r;
  let dU = textureSampleLevel(surfaceSrcTex, linSampler, clamp(place - vec2f(0.0, texel.y), vec2f(0.0), vec2f(1.0)), 0.0).r;
  let dD = textureSampleLevel(surfaceSrcTex, linSampler, clamp(place + vec2f(0.0, texel.y), vec2f(0.0), vec2f(1.0)), 0.0).r;
  var macroN = normalize(vec3f(toPicture(vec2f(dL - dR, dU - dD)) * 1.9, 0.45));
  var look = f32(matId);

  // Sun direction and 2-tap 2.5D self-shadowing toward (sunX, sunY).
  let sunUv = (cfg.dropCfg.xy - 0.5) * scale + 0.5 + shift;
  let toSun = vec2f((sunUv.x - uv.x) * 1.6, sunUv.y - uv.y);
  let sunLen = max(length(toSun), 1e-4);
  let sunStepUv = toTank(toSun / sunLen) * INV_ASPECT_VEC;
  let dSun1 = textureSampleLevel(surfaceSrcTex, linSampler, clamp(place + sunStepUv * 0.014, vec2f(0.0), vec2f(1.0)), 0.0).r;
  let dSun2 = textureSampleLevel(surfaceSrcTex, linSampler, clamp(place + sunStepUv * 0.032, vec2f(0.0), vec2f(1.0)), 0.0).r;
  let occ = clamp((dSun1 - dC) * 0.55 + (dSun2 - dC) * 0.45, 0.0, 1.5);
  let sunShadow = clamp(1.0 - 0.52 * smoothstep(0.02, 0.75, occ) - 0.16 * smoothstep(0.6, 2.2, dC), 0.34, 1.0);

  let lightDir = normalize(vec3f(toSun.x, toSun.y, 0.62));
  let phase = cfg.boundsCfg.w;
  let palCol = samplePalette(p.huePhase + phase);
  let sparkle = hashU32(iIdx * 97u + 31u);
  let strain = clamp(finiteF32(p.jp, 1.0), 0.0, 3.0);

  var col = palCol;
  if (matId == 2u) {
    // Sable: warm golden dune grains harmoniously tinted by active palette + compression depth.
    let dune = mix(vec3f(0.76, 0.56, 0.31), vec3f(0.95, 0.80, 0.52), p.huePhase);
    let compDark = 1.0 - 0.22 * clamp(strain, 0.0, 1.0);
    // Wet sand is darker and keeps more of its own colour.
    let wet = cfg.glassCfg.w;
    col = mix(dune, palCol * 1.05, 0.72 - 0.37 * wet) * compDark * (0.86 + 0.28 * sparkle) * (1.0 - 0.38 * wet);
    if (isWall()) {
      let clay = mix(vec3f(0.32, 0.135, 0.09), vec3f(0.60, 0.34, 0.23), p.huePhase);
      col = mix(clay, palCol, 0.07) * (0.88 + 0.24 * sparkle);
      if (p.huePhase < 0.0) { col = vec3f(0.62, 0.58, 0.52) * (0.85 + 0.3 * sparkle); }
      if (isBall(iIdx)) {
        // A polished ball: its normal comes from the place of the grain in it.
        let off = ballOffset(iIdx) / ${BALL.radius};
        macroN = vec3f(toPicture(p.f0 * off.x + p.f1 * off.y), sqrt(max(1.0 - dot(off, off), 0.0)));
        col = vec3f(0.34, 0.37, 0.42);
        look = 6.0;
      }
    }
  } else {
    // Neige: white powder, bluer where it is pressed.
    let compact = clamp((strain - 1.0) * 0.9, 0.0, 0.55);
    let snowBase = mix(vec3f(0.95, 0.97, 1.0), vec3f(0.76, 0.86, 0.98), compact);
    col = mix(snowBase, mix(vec3f(0.92, 0.95, 1.0), palCol, 0.22), 0.30);
    col *= mix(vec3f(0.74, 0.81, 0.93), vec3f(1.0), smoothstep(0.02, 0.18, strain));
    if (p.huePhase < -0.5) { col = select(select(vec3f(0.62, 0.05, 0.06), vec3f(0.03, 0.03, 0.04), p.huePhase > -2.5), vec3f(0.95, 0.36, 0.05), p.huePhase > -1.5); }
  }

  return GrainVert(
    grainClip(uv, corner * radPx),
    corner,
    vec4f(col, clamp(cfg.optCfg.z, 0.0, 1.0)),
    macroN,
    lightDir,
    vec4f(sunShadow, look, sparkle, strain),
    // The ink of the fluid is the dust.
    select(0.0, 0.8 - 0.8 * exp(-0.55 * textureSampleLevel(velocityTex, linSampler, uv, 0.0).x), cfg.aimCfg.w > 0.0),
    vec2f(grainHeight(iIdx, p.huePhase, p.jp), radPx)
  );
}

@fragment
fn fragGrain(g: GrainVert) -> @location(0) vec4f {
  let r2 = dot(g.localUv, g.localUv);
  if (r2 > 1.0) {
    discard;
  }

  let matId = u32(g.shadeInfo.y + 0.5);
  let grainN = vec3f(g.localUv.x, g.localUv.y, sqrt(max(1.0 - r2, 0.0)));
  let macroN = normalize(g.macroNormal);
  let lightDir = normalize(g.lightVec);
  let viewDir = vec3f(0.0, 0.0, 1.0);
  let halfVec = normalize(lightDir + viewDir);
  var sunShadow = g.shadeInfo.x;
  var open = 1.0;
  if (cfg.shadeCfg.x > 0.0 && matId != 6u) { // nothing is in front of the ball
    let height = g.rise.x + g.rise.y * grainN.z;
    // Another grain is in front.
    if (heightAt(g.clipPos.xy) > height + max(0.1 * g.rise.y, 0.2)) { discard; }
    let light = grainLight(g.clipPos.xy, height, g.rise.y, lightDir);
    sunShadow *= max(1.0 - cfg.shadeCfg.x * 0.75 * (1.0 - light.x), 0.0);
    // The second factor gives back the light that the shadows take on average.
    open = max(1.0 - cfg.shadeCfg.x * 0.55 * (1.0 - light.y), 0.0) * (1.0 + 0.3 * cfg.shadeCfg.x);
  }

  // Blend macro 2.5D relief normal with micro grain sphere normal per material.
  var microMix = 0.55;
  if (matId == 2u) {
    microMix = 0.72; // Distinct granular sand facets
  } else if (matId == 6u) {
    microMix = 0.0; // polished ball
  } else {
    microMix = 0.48; // Soft powdery snow clumps
  }
  let n = normalize(mix(macroN, grainN, microMix));
  let ndotl = max(dot(n, lightDir), 0.0);
  let ndoth = max(dot(n, halfVec), 0.0);
  let ndotv = max(dot(n, viewDir), 0.0);

  var rgb = g.baseColor.rgb;
  if (matId == 2u) {
    // Sable: matte granular diffuse + subtle quartz micro-glint.
    let diff = 0.28 + 0.80 * (ndotl * sunShadow);
    let glintMask = step(0.86, g.shadeInfo.z);
    let glint = pow(ndoth, 36.0) * 0.65 * glintMask * sunShadow;
    // A film of water shines on the edge that faces the light.
    let film = cfg.glassCfg.w * pow(max(dot(normalize(mix(macroN, grainN, 0.35)), halfVec), 0.0), 18.0) * 0.30 * sunShadow;
    rgb = rgb * diff + vec3f(1.0, 0.95, 0.84) * glint + vec3f(0.86, 0.93, 1.0) * film;
  } else if (matId == 6u) {
    let sky = 0.5 - 0.5 * n.y;
    let spec = pow(ndoth, 60.0) * 1.6 + pow(ndoth, 9.0) * 0.18;
    rgb = rgb * (0.16 + 0.95 * ndotl + 0.35 * sky * sky) + vec3f(1.0, 0.97, 0.92) * spec + vec3f(0.30, 0.38, 0.50) * pow(1.0 - ndotv, 3.0) * 0.5;
  } else {
    // Neige: wrapped diffuse + cool shadow tint + icy sparkle.
    let wrapDiff = clamp((dot(n, lightDir) + 0.35) / 1.35, 0.0, 1.0) * sunShadow;
    let coolShadow = vec3f(0.56, 0.70, 0.90) * (1.0 - wrapDiff) * 0.42;
    let glint = pow(ndoth, 42.0) * 0.55 * step(0.82, g.shadeInfo.z) * sunShadow;
    rgb = rgb * (0.46 + 0.66 * wrapDiff) + coolShadow + vec3f(0.95, 0.98, 1.0) * glint;
  }

  let luma = dot(rgb, vec3f(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3f(luma), rgb, clamp(cfg.renderCfg.w, 0.0, 2.0)) * clamp(cfg.optCfg.x, 0.25, 2.2);

  // Dust in front of the grains.
  rgb *= open;
  rgb = mix(rgb, select(vec3f(0.52, 0.47, 0.40), vec3f(0.60, 0.66, 0.76), isSnow()), g.veil);

  // A grain that hides others must be opaque up to its edge.
  let edgeSoft = select(0.58, 0.84, cfg.shadeCfg.x > 0.0);
  let alpha = smoothstep(1.0, edgeSoft, sqrt(r2)) * g.baseColor.a;
  return vec4f(max(rgb, vec3f(0.0)), alpha);
}

// Colour of one phase of Dam Break (4) and Rayleigh-Taylor (5).
fn bifluidTint(isPhaseB: bool, cue: f32, spd: f32) -> vec3f {
  let matId = u32(cfg.physCfg.x + 0.5);
  let themeId = u32(cfg.tiltCfg.y + 0.5);
let mixK = clamp(0.28 + 0.72 * cue + 0.50 * spd, 0.0, 1.0);

  let palA = samplePalette(0.68 + cfg.boundsCfg.w);
  let palB = samplePalette(0.22 + cfg.boundsCfg.w);
  var rgb = vec3f(0.0);
  if (themeId == 1u) {
    // Indigo & Ivoire (high hue + luminance contrast).
    let ivory = vec3f(0.92, 0.86, 0.72) * (0.90 + 0.18 * cue + 0.12 * spd);
    let indigo = mix(vec3f(0.075, 0.110, 0.24), vec3f(0.19, 0.27, 0.50), mixK);
    rgb = select(ivory, indigo, isPhaseB);
  } else if (themeId == 2u) {
    // Corail & Émeraude.
    let coral = vec3f(0.88, 0.36, 0.26) * (0.90 + 0.22 * cue + 0.14 * spd);
    let emerald = mix(vec3f(0.025, 0.20, 0.18), vec3f(0.08, 0.48, 0.42), mixK);
    rgb = select(coral, emerald, isPhaseB);
  } else if (themeId == 3u) {
    // Active studio palette drives both phases directly.
    rgb = select(palA * (0.92 + 0.25 * cue + 0.16 * spd), palB * (0.78 + 0.35 * mixK), isPhaseB);
  } else {
    // 0: Iconic vibrant golden-yellow vs luminous silver-slate in linear HDR space (AgX-friendly).
    let goldBase = vec3f(1.06, 0.62, 0.004) * (0.90 + 0.22 * cue + 0.14 * spd);
    let slateLow = select(vec3f(0.32, 0.35, 0.42), vec3f(0.26, 0.29, 0.35), matId == 5u);
    let slateHigh = select(vec3f(0.84, 0.87, 0.92), vec3f(0.38, 0.41, 0.48), matId == 5u);
    let slateBase = mix(slateLow, slateHigh, mixK);
    rgb = select(mix(goldBase, palA * 0.95, 0.14), mix(slateBase, palB * 0.85, 0.12), isPhaseB);
  }
  return rgb;
}

// What a thickness of 1 takes from the light, and how bright the liquid is.
fn liquidInk(silver: bool) -> vec4f {
  let tint = bifluidTint(silver, 0.1, 0.0);
  let level = max(tint.r, max(tint.g, tint.b));
  let ink = -log(clamp((tint + 0.004) / (level + 0.004), vec3f(0.03), vec3f(0.97)));
  return vec4f(ink * clamp(1.1 / max(ink.r, max(ink.g, ink.b)), 1.0, mix(1.7, 1.0, smoothstep(0.5, 0.9, level))), level);
}

// How full the place is with one of the two liquids, whichever it is: 0.5 on a border, 1 in the middle of a mass.
fn fullness(s: vec2f) -> f32 { return max(s.g, s.r - s.g); }
fn dome(full: f32) -> f32 {
  let t = clamp((full - 0.5) * 2.0, 0.0, 1.0);
  return sqrt(1.0 - (1.0 - t) * (1.0 - t));
}
fn liquidCover(s: vec4f) -> vec2f {
  let c = smoothstep(0.02, 0.28, s.r);
  return vec2f(c, c * clamp(s.g / max(s.r, 0.02), 0.0, 1.0));
}

// Half the size of the map. rg = cover and silver around here, ba = the same three times as wide.
fn spreadLiquids(p: vec2i, step: vec2f, first: bool) {
  let size = vec2f(textureDimensions(surfaceDstTex));
  if (any(vec2f(p) >= size)) { return; }
  let uv = (vec2f(p) + 0.5) / size;
  var sum = vec4f(0.0);
  var total = 0.0;
  for (var k = -7; k <= 7; k++) {
    let w = exp(-f32(k * k) / 16.0);
    let near = textureSampleLevel(surfaceSrcTex, linSampler, uv + step * f32(k) / size, 0.0);
    let far = textureSampleLevel(surfaceSrcTex, linSampler, uv + step * f32(k) * 3.0 / size, 0.0);
    sum += select(vec4f(near.rg, far.ba), vec4f(liquidCover(near), liquidCover(far)), first) * w;
    total += w;
  }
  textureStore(surfaceDstTex, p, sum / total);
}
@compute @workgroup_size(8, 8)
fn spreadLiquidsH(@builtin(global_invocation_id) id: vec3u) { spreadLiquids(vec2i(id.xy), vec2f(1.0, 0.0), true); }
@compute @workgroup_size(8, 8)
fn spreadLiquidsV(@builtin(global_invocation_id) id: vec3u) { spreadLiquids(vec2i(id.xy), vec2f(0.0, 1.0), false); }

// rgb = light of the sun that is left here, after the liquids above. a = thickness of the liquid.
@compute @workgroup_size(8, 8)
fn lightLiquids(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(surfaceDstTex);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  let slant = clamp((cfg.dropCfg.x - outOfTank(uv).x) * 0.9, -0.7, 0.7);
  let toward = toTank(normalize(vec2f(slant, -1.0))) * INV_ASPECT_VEC;
  let gold = liquidInk(false).rgb;
  let silver = liquidInk(true).rgb;
  var kept = vec3f(0.0);
  var d = 0.006;
  for (var k = 0; k < 48; k++) {
    let long = 0.006 + 0.0007 * f32(k);
    let q = uv + toward * (d + 0.5 * long);
    if (any(q < vec2f(0.0)) || any(q > vec2f(1.0))) { break; }
    let s = textureSampleLevel(shareTex, linSampler, q, 0.0).rg;
    // The last step ends at the edge of the tank, not after it.
    let left = clamp(min((1.0 - abs(2.0 * q.x - 1.0)) * 0.8, 0.5 - abs(q.y - 0.5)) / long + 0.5, 0.0, 1.0);
    kept += (gold * (s.r - s.g) + silver * s.g + 0.25 * s.r) * long * left;
    d += long;
  }
  let wide = textureLoad(shareTex, id.xy, 0);
  textureStore(surfaceDstTex, id.xy, vec4f(exp(-kept * 1.1), 0.45 * dome(fullness(wide.rg)) + 0.55 * dome(fullness(wide.ba))));
}

// Smooth reading of that map, as surfaceAt does.
fn lightAt(uv: vec2f) -> vec4f {
  let size = vec2f(textureDimensions(shareTex));
  let p = clamp(uv, vec2f(0.0), vec2f(1.0)) * size - 0.5;
  let base = floor(p);
  let f = p - base;
  let g = 1.0 - f;
  let w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  let w3 = f * f * f / 6.0;
  let a = g * g * g / 6.0 + w1;
  let b = 1.0 - a;
  let lo = (base - 0.5 + w1 / a) / size;
  let hi = (base + 1.5 + w3 / b) / size;
  return a.y * (a.x * textureSampleLevel(shareTex, linSampler, lo, 0.0) + b.x * textureSampleLevel(shareTex, linSampler, vec2f(hi.x, lo.y), 0.0))
       + b.y * (a.x * textureSampleLevel(shareTex, linSampler, vec2f(lo.x, hi.y), 0.0) + b.x * textureSampleLevel(shareTex, linSampler, hi, 0.0));
}

// "Continu": the two liquids as one surface with a clean border between them.
// Map: r = density, then silver share, speed and swirl, all three weighted by the density.
@fragment
@diagnostic(off, derivative_uniformity) // the pixels that leave early are the empty ones around the liquids
fn fragBifluidSurface(v: WaterVert) -> @location(0) vec4f {
  let aspect = cfg.viewCfg.x / max(cfg.viewCfg.y, 1.0);
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
  let shift = vec2f(0.0, (1.0 - scale.y) * 0.5);
  let uv = (v.screenUv - 0.5) * scale + 0.5 + shift;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4f(0.0);
  }
  if (cfg.boundsCfg.y > 0.5 && sampleSolidUv(uv).g <= 0.0) {
    return vec4f(0.0);
  }
  let inside = intoTank(uv);
  if (cfg.turnCfg.z > 1.0 && !isHourglass()) {
    let glass = tankGlass(inside);
    if (glass.x < 0.0) { return vec4f(GLASS, glass.y); }
  }
  // Particles stop short of the walls: a thin band is stretched up to the edge, two colours would leave streaks.
  let gap = 2.05 * cfg.gridCfg.z * INV_ASPECT_VEC + 1.5 / cfg.renderCfg.xy;
  var place = inside + max(gap - inside / 3.0, vec2f(0.0)) - max(gap - (1.0 - inside) / 3.0, vec2f(0.0));
  var held = 1.0;
  if (isHourglass()) {
    let glass = wallAt(inside);
    if (glass.g < -0.004) { return vec4f(0.0); }
    // The liquid ends inside the thickness of the glass, on a soft edge.
    held = smoothstep(-0.0025, -0.0005, glass.g);
    place = inside + glass.ba * max(0.9 * cfg.gridCfg.z + 1.5 / cfg.renderCfg.y - glass.g / 3.0, 0.0) * INV_ASPECT_VEC;
  }
  let s = surfaceAt(place);
  if (s.r < 0.02) {
    return vec4f(0.0);
  }
  // Both liquids are round, and meet in a groove: a little of the relief follows the border, the rest is as wide as the mass.
  let texel = 1.0 / cfg.renderCfg.xy;
  let around = array<vec2f, 4>(place + vec2f(texel.x, 0.0), place - vec2f(texel.x, 0.0), place + vec2f(0.0, texel.y), place - vec2f(0.0, texel.y));
  var near: array<f32, 4>;
  var high: array<f32, 4>;
  var dens: array<f32, 4>;
  for (var k = 0; k < 4; k++) {
    let m = surfaceAt(around[k]);
    let c = liquidCover(m);
    dens[k] = m.r;
    near[k] = fullness(vec2f(c.r, c.r * smoothstep(0.08, 0.92, c.g / max(c.r, 0.02))));
    high[k] = lightAt(around[k] + (around[k] - place)).a;
  }
  // The edge with the air is as sharp as the screen allows.
  let steep = length(vec2f(dens[0] - dens[1], dens[2] - dens[3])) * 0.5;
  let soft = clamp(steep * 0.8 * cfg.renderCfg.y * cfg.turnCfg.z * scale.y / cfg.viewCfg.y, 0.01, 0.09);
  let cover = held * smoothstep(-soft, soft, s.r - 0.15);
  let here = lightAt(place);
  let thick = here.a;
  let slope = (vec2f(near[0] - near[1], near[2] - near[3]) * 0.010 + vec2f(high[0] - high[1], high[2] - high[3]) * 0.5 * 0.045) * 0.5 * cfg.renderCfg.y;
  let n = normalize(vec3f(-toPicture(slope), 1.0));
  let sunUv = (cfg.dropCfg.xy - 0.5) * scale + 0.5 + shift;
  let lightDir = normalize(vec3f((sunUv.x - uv.x) * 1.6, min(sunUv.y - uv.y, 0.0) - 0.35, 0.65));
  let lit = max(dot(n, lightDir), 0.0);
  let away = clamp(-dot(n.xy, lightDir.xy) * 1.4, 0.0, 1.0);
  let sun = here.rgb;
  let shade = 1.0 - dot(sun, vec3f(0.333));

  // Clear liquids: the thicker they are, the deeper their colour. The light gathers on the side away from the sun.
  let share = smoothstep(0.40, 0.60, s.g / max(s.r, 0.02));
  let inkA = liquidInk(false);
  let inkB = liquidInk(true);
  let ink = mix(inkA, inkB, share);
  let through = exp(-ink.rgb * (0.35 + 0.65 * thick + 0.6 * shade));
  var rgb = ink.a * (through * (0.16 + 0.95 * lit) * mix(vec3f(dot(sun, vec3f(0.333))), sun, 0.5)
    + through * 0.18
    + exp(-ink.rgb * 0.45) * sun * away * 0.75);

  // They are a little cloudy: this part shows their plain colour.
  let plain = mix(bifluidTint(false, 0.1, 0.0), bifluidTint(true, 0.1, 0.0), share);
  rgb = mix(rgb, plain * (0.35 + 0.65 * lit) * (0.45 + 0.55 * (1.0 - shade)), mix(0.5, 0.28, smoothstep(0.25, 0.6, ink.a)));

  // Light shafts that lean with the sun and fade with the depth.
  let ray = (uv.x * 1.6 + (sunUv.x - uv.x) * 0.9 * uv.y) * 24.0;
  let shafts = sin(ray + 1.7 * sin(ray * 0.37 + cfg.simCfg.y * 0.45)) * sin(ray * 0.61 - cfg.simCfg.y * 0.34 + 2.0);
  rgb *= 1.0 + 0.16 * shafts * smoothstep(0.02, 0.25, shade) * smoothstep(1.0, 0.35, shade);

  // Reflections: a window near the sun, and the sky on the edges that look up.
  // On a sharp bend the window is thinner than a pixel: mean of four points of the pixel, or it breaks into dots.
  let side = normalize(cross(lightDir, vec3f(0.0, 1.0, 0.0)));
  let spots = array<vec2f, 4>(vec2f(-0.125, -0.375), vec2f(0.375, -0.125), vec2f(0.125, 0.375), vec2f(-0.375, 0.125));
  let bendX = dpdx(n);
  let bendY = dpdy(n);
  var pane = 0.0;
  for (var k = 0; k < 4; k++) {
    let r = reflect(vec3f(0.0, 0.0, -1.0), normalize(n + spots[k].x * bendX + spots[k].y * bendY));
    let window = abs(vec2f(dot(r, side), dot(r, cross(side, lightDir))));
    pane += 0.25 * smoothstep(0.24, 0.16, window.x) * smoothstep(0.18, 0.10, window.y) * step(0.0, dot(r, lightDir));
  }
  // Where the surface turns so fast that the window is a few pixels wide, it blinks when the liquid moves: it fades out there.
  let own = liquidCover(s);
  let middle = fullness(vec2f(own.r, own.r * smoothstep(0.08, 0.92, own.g / max(own.r, 0.02))));
  let turn = length(vec2f(near[0] + near[1], near[2] + near[3]) - 2.0 * middle) * 0.010 * cfg.renderCfg.y * cfg.renderCfg.y * cfg.turnCfg.z * scale.y / cfg.viewCfg.y;
  pane *= smoothstep(0.09, 0.02, turn);
  let fresnel = 0.04 + 0.96 * pow(1.0 - n.z, 3.0);
  rgb += vec3f(1.0, 0.98, 0.95) * pane * 0.55 + vec3f(0.80, 0.88, 1.0) * fresnel * 0.5 * max(-n.y, 0.0);

  let luma = dot(rgb, vec3f(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3f(luma), rgb, clamp(cfg.renderCfg.w, 0.0, 2.0)) * clamp(cfg.optCfg.x, 0.25, 2.2);
  return vec4f(max(rgb, vec3f(0.0)), cover * clamp(cfg.optCfg.z, 0.0, 1.0));
}

// Glass, plates and posts of the hourglass, over the matter. q starts from the middle of the neck.
fn hourglass(q: vec2f) -> vec4f {
  let wide = cfg.glassCfg.x;
  let high = cfg.glassCfg.z;
  let soft = 1.2 * cfg.turnCfg.z / cfg.viewCfg.y;
  let sun = normalize(vec3f(toTank(vec2f((cfg.dropCfg.x - 0.5) * 1.6, cfg.dropCfg.y - 0.5)), 0.45));
  // Brass plates: a half cylinder seen from the side.
  let plate = abs(q) - vec2f(wide + 0.030, high + 0.022);
  let round = vec2f(0.0, sign(q.y) * (abs(q.y) - high - 0.022) / 0.018);
  let onPlate = smoothstep(soft, -soft, max(plate.x, abs(plate.y) - 0.018));
  let post = (abs(q.x) - wide - 0.012) / 0.006;
  let onPost = smoothstep(soft, -soft, (abs(post) - 1.0) * 0.006) * step(abs(q.y), high + 0.01);
  let slant = clamp(select(vec2f(post * sign(q.x), 0.0), round, abs(q.y) > high + 0.002), vec2f(-1.0), vec2f(1.0));
  let n = vec3f(slant * 0.9, sqrt(max(1.0 - 0.81 * dot(slant, slant), 0.05)));
  let lit = max(dot(n, sun), 0.0);
  let brass = vec3f(0.62, 0.40, 0.17) * (0.10 + 0.75 * lit) + vec3f(1.0, 0.85, 0.6) * 0.7 * pow(lit, 24.0);
  let metal = max(onPlate, onPost * 0.9);
  // Glass: bright where it is seen edge on, with a long reflection on each side.
  let d = glassDistance(q);
  let t = abs(q.y) / high;
  let side = mix(1.0, 0.6, smoothstep(-0.12, 0.12, toPicture(q).x));
  let wall = smoothstep(soft, -soft, abs(d - 0.0005) - 0.0022);
  let rim = 0.24 * exp(-max(d, 0.0) / 0.014) * step(0.0, d);
  let streak = 0.42 * exp(-pow((d - 0.030) / 0.0065, 2.0)) * smoothstep(0.30, 0.50, t) * smoothstep(0.86, 0.70, t);
  let shine = clamp(wall * 0.8 * side + rim * side + streak * side, 0.0, 0.85) * step(-0.004, d);
  return mix(vec4f(0.80, 0.90, 1.0, shine), vec4f(brass, 1.0), metal);
}

fn valueNoise(p: vec2f) -> f32 {
  let c = vec2i(floor(p));
  let f = fract(p) * fract(p) * (3.0 - 2.0 * fract(p));
  let at = vec4u(bitcast<vec2u>(c), bitcast<vec2u>(c + 1));
  let h = vec4f(hashU32(at.x * 73u + at.y * 1319u), hashU32(at.z * 73u + at.y * 1319u), hashU32(at.x * 73u + at.w * 1319u), hashU32(at.z * 73u + at.w * 1319u));
  return mix(mix(h.x, h.y, f.x), mix(h.z, h.w, f.x), f.y);
}

// The slope: dark layered rock.
fn rock(p: vec2f) -> vec4f {
  let d = -(rockDistance(p) - 0.9 * cfg.gridCfg.z);
  let q = vec2f(p.x * 0.8 + p.y * 0.6, p.y * 0.8 - p.x * 0.6);
  let layers = valueNoise(q * vec2f(9.0, 60.0)) * 0.55 + valueNoise(q * vec2f(28.0, 150.0)) * 0.3 + valueNoise(p * 300.0) * 0.15;
  let lit = 0.35 + 0.65 * exp(-max(d, 0.0) / 0.10);
  return vec4f(mix(vec3f(0.05, 0.055, 0.065), vec3f(0.42, 0.44, 0.48), layers * layers * 1.6) * lit, smoothstep(0.0, 1.5 / cfg.viewCfg.y, d));
}

// The glass alone, for the matter drawn grain by grain, or the rock behind the snow.
@fragment
fn fragGlass(v: WaterVert) -> @location(0) vec4f {
  let aspect = cfg.viewCfg.x / max(cfg.viewCfg.y, 1.0);
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
  let uv = (v.screenUv - 0.5) * scale + 0.5 + vec2f(0.0, (1.0 - scale.y) * 0.5);
  let inside = intoTank(uv);
  if (isSnow()) { return rock(uv * ASPECT_VEC); }
  if (isHourglass()) { return hourglass((inside - vec2f(0.5, cfg.turnCfg.w)) * ASPECT_VEC); }
  let glass = tankGlass(inside);
  return vec4f(GLASS, select(0.0, glass.y, glass.x < 0.0));
}

// "Grains": every particle as a small disc, without any texture reading.
struct BifluidVert {
  @builtin(position) pos: vec4f,
  @location(0) localUv: vec2f,
  @location(1) tint: vec4f,
}

@vertex
fn vertBifluid(@builtin(vertex_index) vIdx: u32, @builtin(instance_index) iIdx: u32) -> BifluidVert {
  let p = particlesRO[iIdx];
  let corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  let corner = corners[vIdx % 6u];

  let uv = outOfTank(clamp(p.pos * INV_ASPECT_VEC, vec2f(0.0), vec2f(1.0)));
  let aspect = cfg.viewCfg.x / max(cfg.viewCfg.y, 1.0);
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
  let shift = vec2f(0.0, (1.0 - scale.y) * 0.5);

  let radPx = max(cfg.renderCfg.z, 1.05);
  let px = uv + (corner * radPx) * scale / max(cfg.viewCfg.xy, vec2f(1.0));
  let ndc = (px - 0.5 - shift) * vec2f(2.0, -2.0) / scale;

  let cue = clamp(finiteF32(p.jp, 0.0), -0.20, 0.55);
  let spd = clamp(length(p.vel) * 0.42, 0.0, 1.0);
  var rgb = bifluidTint(p.huePhase > 0.5, cue, spd);

  let luma = dot(rgb, vec3f(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3f(luma), rgb, clamp(cfg.renderCfg.w, 0.0, 2.0)) * clamp(cfg.optCfg.x, 0.25, 2.2);

  return BifluidVert(
    vec4f(ndc, 0.0, 1.0),
    corner,
    vec4f(max(rgb, vec3f(0.0)), clamp(cfg.optCfg.z, 0.0, 1.0))
  );
}

@fragment
fn fragBifluid(b: BifluidVert) -> @location(0) vec4f {
  let r2 = dot(b.localUv, b.localUv);
  if (r2 > 1.0) {
    discard;
  }
  let alpha = smoothstep(1.0, 0.58, sqrt(r2)) * b.tint.a;
  return vec4f(b.tint.rgb, alpha);
}
`;

export async function makeMpm(device, format) {
  const shader = device.createShaderModule({
    label: "MLS-MPM 2D Free-Surface Engine",
    code: mpmShaderCode
  });
  const diag = await shader.getCompilationInfo();
  const errs = diag.messages.filter(m => m.type === "error");
  if (errs.length) {
    throw Error("mpm.wgsl: " + errs.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  }

  const highest = { srcFactor: "one", dstFactor: "one", operation: "max" };
  const blend = {
    color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }
  };

  const [
    seedPipe,
    dropPipe,
    clearGridPipe,
    p2gPipe,
    updateGridPipe,
    g2pPipe,
    clearSplatPipe,
    splatPipe,
    resolveSplatPipe,
    blurHPipe,
    blurVPipe,
    waterPipe,
    grainsPipe,
    heightPipe,
    bifluidPipe,
    bifluidSurfacePipe,
    jellyPipe,
    glassPipe,
    gatherSharePipe,
    borderPullPipe,
    pullParticlesPipe,
    turnParticlesPipe,
    layerSandPipe,
    smoothBorderPipe,
    restoreBorderPipe,
    widenHPipe,
    widenVPipe,
    clearTilesPipe,
    countTilesPipe,
    scanTileRowPipe,
    scanTileRowsPipe,
    orderByTilePipe,
    p2gTiledPipe,
    g2pTiledPipe,
    putBackPipe,
    tendWallPipe,
    raiseDustPipe,
    gatherDustPipe,
    spreadLiquidsHPipe,
    spreadLiquidsVPipe,
    lightLiquidsPipe
  ] = await Promise.all([
    device.createComputePipelineAsync({ label: "mpmSeed", layout: "auto", compute: { module: shader, entryPoint: "seedParticles" } }),
    device.createComputePipelineAsync({ label: "mpmDrop", layout: "auto", compute: { module: shader, entryPoint: "dropParticles" } }),
    device.createComputePipelineAsync({ label: "mpmClearGrid", layout: "auto", compute: { module: shader, entryPoint: "clearMpmGrid" } }),
    device.createComputePipelineAsync({ label: "mpmP2G", layout: "auto", compute: { module: shader, entryPoint: "p2g" } }),
    device.createComputePipelineAsync({ label: "mpmUpdateGrid", layout: "auto", compute: { module: shader, entryPoint: "updateMpmGrid" } }),
    device.createComputePipelineAsync({ label: "mpmG2P", layout: "auto", compute: { module: shader, entryPoint: "g2p" } }),
    device.createComputePipelineAsync({ label: "mpmClearSplat", layout: "auto", compute: { module: shader, entryPoint: "clearSplat" } }),
    device.createComputePipelineAsync({ label: "mpmSplat", layout: "auto", compute: { module: shader, entryPoint: "splatMpm" } }),
    device.createComputePipelineAsync({ label: "mpmResolveSplat", layout: "auto", compute: { module: shader, entryPoint: "resolveSplat" } }),
    device.createComputePipelineAsync({ label: "mpmBlurSplatH", layout: "auto", compute: { module: shader, entryPoint: "blurSplatH" } }),
    device.createComputePipelineAsync({ label: "mpmBlurSplatV", layout: "auto", compute: { module: shader, entryPoint: "blurSplatV" } }),
    device.createRenderPipelineAsync({
      label: "mpmDrawWater",
      layout: "auto",
      vertex: { module: shader, entryPoint: "vertWater" },
      fragment: { module: shader, entryPoint: "fragWater", targets: [{ format, blend }] }
    }),
    device.createRenderPipelineAsync({
      label: "mpmDrawGrains",
      layout: "auto",
      vertex: { module: shader, entryPoint: "vertGrain" },
      fragment: { module: shader, entryPoint: "fragGrain", targets: [{ format, blend }] }
    }),
    device.createRenderPipelineAsync({
      label: "mpmHeights",
      layout: "auto",
      vertex: { module: shader, entryPoint: "vertHeight" },
      fragment: { module: shader, entryPoint: "fragHeight", targets: [{ format: "r16float", blend: { color: highest, alpha: highest } }] }
    }),
    device.createRenderPipelineAsync({
      label: "mpmDrawBifluid",
      layout: "auto",
      vertex: { module: shader, entryPoint: "vertBifluid" },
      fragment: { module: shader, entryPoint: "fragBifluid", targets: [{ format, blend }] }
    }),
    device.createRenderPipelineAsync({
      label: "mpmDrawBifluidSurface",
      layout: "auto",
      vertex: { module: shader, entryPoint: "vertWater" },
      fragment: { module: shader, entryPoint: "fragBifluidSurface", targets: [{ format, blend }] }
    }),
    device.createRenderPipelineAsync({
      label: "mpmDrawJelly",
      layout: "auto",
      vertex: { module: shader, entryPoint: "vertWater" },
      fragment: { module: shader, entryPoint: "fragJelly", targets: [{ format, blend }] }
    }),
    device.createRenderPipelineAsync({
      label: "mpmDrawGlass",
      layout: "auto",
      vertex: { module: shader, entryPoint: "vertWater" },
      fragment: { module: shader, entryPoint: "fragGlass", targets: [{ format, blend }] }
    }),
    ...["gatherShare", "borderPull", "pullParticles", "turnParticles", "layerSand", "smoothBorder", "restoreBorder", "widenH", "widenV", "clearTiles", "countTiles", "scanTileRow", "scanTileRows", "orderByTile", "p2gTiled", "g2pTiled", "putBack", "tendWall", "raiseDust", "gatherDust", "spreadLiquidsH", "spreadLiquidsV", "lightLiquids"].map(entryPoint =>
      device.createComputePipelineAsync({ label: "mpm:" + entryPoint, layout: "auto", compute: { module: shader, entryPoint } }))
  ]);

  const linSampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });

  // Uniform data (26 * vec4f). Allocated lazily on first activation.
  const uData = new Float32Array(104);
  let paramsBuf = null;
  let emptyStrokesBuf = null;

  // Lazily allocated simulation buffers & textures.
  let particlesBuf = null;
  let particleCapacity = 0;
  let gridAtomicBuf = null;
  let gridVelBuf = null;
  let gridW = 0;
  let gridH = 0;
  let gridRows = 0; // of all the bodies

  let splatAtomicBuf = null;
  let surfaceTexA = null;
  let surfaceTexB = null;
  let surfaceViewA = null;
  let surfaceViewB = null;
  let build = 0; // how the sand of now started: 1 as a castle, 2 as a brick wall
  let wallClock = null; // { start, round, thrown }
  let dust = null; // map for the fluid, only for the scenes that raise dust
  let dusty = false;
  let shaded = false; // the grains throw shadows on each other
  let heights = null; // { texture, view, group }, as large as the picture
  let drawsMap = false; // the picture reads the surface map (two-phase "Grains" does not)
  let mapFresh = false; // the map shows the matter where it is now

  // Cached bind groups.
  let clearGridGroup = null;
  let p2gGroup = null;
  // Tile sort of the large counts: counters, sorted particle numbers and their bind groups.
  let tileBuf = null;
  let orderBuf = null;
  let sortedBuf = null;
  let tileGroups = null;
  let g2pTiledGroup = null;
  let clearSplatGroup = null;
  let splatGroup = null;
  let resolveSplatGroup = null;
  let blurHGroup = null;
  let blurVGroup = null;
  let grainsGroup = null;
  let grainsVeil = null;
  let bifluidGroup = null;
  let bifluidSurfaceGroup = null;
  let tension = null; // textures and bind groups of the surface tension
  let turnGroup = null;
  let layerGroup = null;
  let wallGroup = null;
  let glassGroup = null;
  let border = null;
  let liquidLight = null; // light and thickness of the two liquids
  let borderFresh = false; // the smoothed border goes with the map
  let turning = false;
  let hourglass = false;

  let seedGroup = null;
  let dropGroup = null;
  let g2pGroup = null;
  let waterGroup = null;
  let jellyGroup = null;
  let widenGroups = null;
  let updateGridGroups = new WeakMap();

  let lastSolidView = null;
  let lastStrokesBuf = null;

  // Simulation state.
  let enabled = false;
  let activeCount = 0;
  let initializedCount = 0;
  let currentMatId = 0;
  let dropCursor = 0;
  let dropCounter = 1;
  let pendingDrop = null;
  let turned = { every: 0, done: 0 }; // turns of the tank already given to the particles

  function ensureBaseResources() {
    if (!paramsBuf) {
      paramsBuf = device.createBuffer({
        label: "mpmParams",
        size: uData.byteLength,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
    }
    if (!emptyStrokesBuf) {
      emptyStrokesBuf = device.createBuffer({
        label: "mpmEmptyStrokes",
        size: 64,
        usage: GPUBufferUsage.STORAGE
      });
    }
  }

  function ensureSurfaceResources(splatW, splatH) {
    if (surfaceTexA?.width !== splatW || surfaceTexA.height !== splatH) {
      for (const old of [splatAtomicBuf, surfaceTexA, surfaceTexB]) old?.destroy();
      splatGroup = waterGroup = jellyGroup = widenGroups = grainsGroup = bifluidSurfaceGroup = null;
      for (const old of tension?.textures ?? []) old.destroy();
      tension = null;
      for (const old of border?.textures ?? []) old.destroy();
      border = null;
      for (const old of liquidLight?.textures ?? []) old.destroy();
      liquidLight = null;
      mapFresh = false;
      splatAtomicBuf = device.createBuffer({
        label: "mpmSplatAtomic",
        size: splatW * splatH * 4 * 4,
        usage: GPUBufferUsage.STORAGE
      });
      surfaceTexA = device.createTexture({
        label: "mpmSurfaceA",
        size: [splatW, splatH],
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST
      });
      surfaceTexB = device.createTexture({
        label: "mpmSurfaceB",
        size: [splatW, splatH],
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST
      });
      surfaceViewA = surfaceTexA.createView();
      surfaceViewB = surfaceTexB.createView();

      clearSplatGroup = device.createBindGroup({
        layout: clearSplatPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 6, resource: { buffer: splatAtomicBuf } }
        ]
      });
      resolveSplatGroup = device.createBindGroup({
        layout: resolveSplatPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 6, resource: { buffer: splatAtomicBuf } },
          { binding: 8, resource: surfaceViewA }
        ]
      });
      blurHGroup = device.createBindGroup({
        layout: blurHPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 7, resource: surfaceViewA },
          { binding: 8, resource: surfaceViewB }
        ]
      });
      blurVGroup = device.createBindGroup({
        layout: blurVPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 7, resource: surfaceViewB },
          { binding: 8, resource: surfaceViewA }
        ]
      });
    }
  }

  function ensureParticleBuffer(requestedCount) {
    if (particlesBuf && requestedCount <= particleCapacity) {
      return false;
    }
    const nextCap = requestedCount > 262144 ? maxMpmParticles
      : requestedCount > 131072 ? 262144
      : requestedCount > 65536 ? 131072
      : 65536;
    particlesBuf = device.createBuffer({
      label: "mpmParticles",
      size: nextCap * 64,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
    });
    particleCapacity = nextCap;
    initializedCount = 0;

    // Invalidate bind groups referencing particlesBuf.
    tileGroups = null;
    seedGroup = null;
    dropGroup = null;
    p2gGroup = null;
    g2pGroup = null;
    splatGroup = null;
    grainsGroup = null;
    bifluidGroup = null;
    if (tension) tension.particles = null;
    turnGroup = layerGroup = wallGroup = null;
    if (dust) dust.raise = null;
    return true;
  }

  function ensureGridBuffers(nextW, nextH, bodies) {
    if (gridAtomicBuf && gridW === nextW && gridH === nextH && gridRows === nextH * bodies) {
      return false;
    }
    gridW = nextW;
    gridH = nextH;
    gridRows = nextH * bodies;
    const nodeCount = gridW * gridRows;
    gridAtomicBuf = device.createBuffer({
      label: "mpmGridAtomic",
      size: nodeCount * 3 * 4,
      usage: GPUBufferUsage.STORAGE
    });
    gridVelBuf = device.createBuffer({
      label: "mpmGridVel",
      size: nodeCount * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    });

    clearGridGroup = device.createBindGroup({
      layout: clearGridPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramsBuf } },
        { binding: 3, resource: { buffer: gridAtomicBuf } }
      ]
    });
    p2gGroup = null;
    g2pGroup = null;
    waterGroup = null;
    tileGroups = null;
    updateGridGroups = new WeakMap();
    return true;
  }

  function ensureTileResources(solidView) {
    const tileCount = Math.ceil(gridW / 4) * Math.ceil(gridRows / 4) + 256;
    if (!tileBuf || tileBuf.size < tileCount * 4) {
      tileBuf?.destroy();
      tileBuf = device.createBuffer({ label: "mpmTiles", size: tileCount * 4, usage: GPUBufferUsage.STORAGE });
      tileGroups = null;
    }
    if (!orderBuf || orderBuf.size < particleCapacity * 4) {
      orderBuf?.destroy();
      sortedBuf?.destroy();
      orderBuf = device.createBuffer({ label: "mpmOrder", size: particleCapacity * 4, usage: GPUBufferUsage.STORAGE });
      sortedBuf = device.createBuffer({ label: "mpmSorted", size: particleCapacity * 64, usage: GPUBufferUsage.STORAGE });
      tileGroups = null;
    }
    const group = (pipe, entries) => device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: Object.entries(entries).map(([binding, resource]) => ({ binding: Number(binding), resource: resource instanceof GPUBuffer ? { buffer: resource } : resource }))
    });
    if (!tileGroups) {
      g2pTiledGroup = null;
      tileGroups = {
        clear: group(clearTilesPipe, { 0: paramsBuf, 13: tileBuf }),
        count: group(countTilesPipe, { 0: paramsBuf, 2: particlesBuf, 13: tileBuf }),
        row: group(scanTileRowPipe, { 0: paramsBuf, 13: tileBuf }),
        rows: group(scanTileRowsPipe, { 0: paramsBuf, 13: tileBuf }),
        order: group(orderByTilePipe, { 0: paramsBuf, 1: sortedBuf, 2: particlesBuf, 13: tileBuf, 14: orderBuf }),
        p2g: group(p2gTiledPipe, { 0: paramsBuf, 2: sortedBuf, 3: gridAtomicBuf, 15: orderBuf }),
        putBack: group(putBackPipe, { 0: paramsBuf, 1: particlesBuf, 2: sortedBuf, 15: orderBuf })
      };
    }
    g2pTiledGroup ??= group(g2pTiledPipe, { 0: paramsBuf, 1: sortedBuf, 5: gridVelBuf, 10: solidView, 12: linSampler, 15: orderBuf });
  }

  // Built on first use: surface map -> wide share -> slope and pull -> particles.
  // Border passes: from the map to the first texture, then back and forth. The last one is drawn.
  function ensureBorder() {
    if (border) return border;
    const textures = ["mpmBorderA", "mpmBorderB"].map(label => device.createTexture({
      label, size: [surfaceTexA.width, surfaceTexA.height], format: "rgba16float",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
    }));
    const [a, b] = textures.map(texture => texture.createView());
    const step = (pipe, from, to) => [pipe, device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: paramsBuf } }, { binding: 7, resource: from }, { binding: 8, resource: to }, { binding: 12, resource: linSampler }]
    })];
    const again = [step(smoothBorderPipe, b, a), step(restoreBorderPipe, a, b)];
    border = { textures, drawn: b, passes: [
      step(smoothBorderPipe, surfaceViewA, a), again[1], ...Array(BORDER_ROUNDS - 1).fill(again).flat()
    ] };
    return border;
  }

  // Built on first use: smoothed border -> cover of each liquid around here -> light and thickness.
  function ensureLiquidLight() {
    if (liquidLight) return liquidLight;
    const size = [surfaceTexA.width / 2, surfaceTexA.height / 2];
    const textures = ["mpmLiquidsA", "mpmLiquidsB", "mpmLiquidsLight"].map(label => device.createTexture({
      label, size, format: "rgba16float", usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
    }));
    const [a, b, light] = textures.map(texture => texture.createView()), map = ensureBorder().drawn;
    const step = (pipe, entries) => [pipe, device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: Object.entries({ ...entries, 12: linSampler }).map(([binding, resource]) => ({ binding: +binding, resource }))
    })];
    liquidLight = { textures, light, size: size.map(n => Math.ceil(n / 8)), passes: [
      step(spreadLiquidsHPipe, { 7: map, 8: a }),
      step(spreadLiquidsVPipe, { 7: a, 8: b }),
      step(lightLiquidsPipe, { 0: { buffer: paramsBuf }, 8: light, 16: b })
    ] };
    return liquidLight;
  }

  function ensureDust() {
    if (!dust) {
      const buffer = device.createBuffer({ label: "mpmDustSum", size: DUST_SIZE[0] * DUST_SIZE[1] * 12, usage: GPUBufferUsage.STORAGE });
      const texture = device.createTexture({
        label: "mpmDust", size: DUST_SIZE, format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST
      });
      const view = texture.createView();
      dust = { buffer, texture, view, raise: null, gather: device.createBindGroup({
        layout: gatherDustPipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: paramsBuf } }, { binding: 6, resource: { buffer } }, { binding: 8, resource: view }]
      }) };
    }
    dust.raise ??= device.createBindGroup({
      layout: raiseDustPipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: paramsBuf } }, { binding: 1, resource: { buffer: particlesBuf } }, { binding: 6, resource: { buffer: dust.buffer } }]
    });
    return dust;
  }

  function ensureTension() {
    const group = (pipe, entries) => device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: Object.entries(entries).map(([binding, resource]) => ({ binding: +binding, resource }))
    });
    if (!tension) {
      const textures = ["mpmShare", "mpmBorderPull"].map(label => device.createTexture({
        label, size: [surfaceTexA.width / 2, surfaceTexA.height / 2], format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
      }));
      const [share, pull] = textures.map(texture => texture.createView());
      tension = {
        textures, share, pull,
        gather: group(gatherSharePipe, { 7: surfaceViewA, 8: share, 12: linSampler }),
        border: group(borderPullPipe, { 8: pull, 16: share }),
        particles: null
      };
    }
    tension.particles ??= group(pullParticlesPipe, { 0: { buffer: paramsBuf }, 1: { buffer: particlesBuf }, 7: tension.pull, 12: linSampler, 16: tension.share });
    return tension;
  }

  function ensureBindGroups(velocityView, solidView, strokeBuf) {
    if (solidView !== lastSolidView) {
      lastSolidView = solidView;
      seedGroup = null;
      dropGroup = null;
      g2pGroup = null;
      waterGroup = jellyGroup = null;
      bifluidSurfaceGroup = null;
      updateGridGroups = new WeakMap();
    }
    if (strokeBuf !== lastStrokesBuf) {
      lastStrokesBuf = strokeBuf;
      updateGridGroups = new WeakMap();
    }

    if (!seedGroup) {
      seedGroup = device.createBindGroup({
        layout: seedPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 1, resource: { buffer: particlesBuf } },
          { binding: 10, resource: solidView },
          { binding: 12, resource: linSampler }
        ]
      });
    }
    if (!dropGroup) {
      dropGroup = device.createBindGroup({
        layout: dropPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 1, resource: { buffer: particlesBuf } },
          { binding: 10, resource: solidView },
          { binding: 12, resource: linSampler }
        ]
      });
    }
    if (!p2gGroup) {
      p2gGroup = device.createBindGroup({
        layout: p2gPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 2, resource: { buffer: particlesBuf } },
          { binding: 3, resource: { buffer: gridAtomicBuf } }
        ]
      });
    }
    if (!g2pGroup) {
      g2pTiledGroup = null;
      g2pGroup = device.createBindGroup({
        layout: g2pPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 1, resource: { buffer: particlesBuf } },
          { binding: 5, resource: { buffer: gridVelBuf } },
          { binding: 10, resource: solidView },
          { binding: 12, resource: linSampler }
        ]
      });
    }
    if (!splatGroup && splatAtomicBuf) {
      splatGroup = device.createBindGroup({
        layout: splatPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 2, resource: { buffer: particlesBuf } },
          { binding: 6, resource: { buffer: splatAtomicBuf } }
        ]
      });
    }
    if (!waterGroup && surfaceViewA) {
      waterGroup = device.createBindGroup({
        layout: waterPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 5, resource: { buffer: gridVelBuf } },
          { binding: 7, resource: ensureBorder().drawn },
          { binding: 10, resource: solidView },
          { binding: 12, resource: linSampler }
        ]
      });
    }
    if (!jellyGroup && surfaceViewA) {
      jellyGroup = device.createBindGroup({
        layout: jellyPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 7, resource: surfaceViewA },
          { binding: 10, resource: solidView },
          { binding: 12, resource: linSampler }
        ]
      });
    }
    if (!bifluidSurfaceGroup && surfaceViewA) {
      bifluidSurfaceGroup = device.createBindGroup({
        layout: bifluidSurfacePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 7, resource: ensureBorder().drawn },
          { binding: 10, resource: solidView },
          { binding: 12, resource: linSampler },
          { binding: 16, resource: ensureLiquidLight().light }
        ]
      });
    }
    if (!bifluidGroup) {
      bifluidGroup = device.createBindGroup({
        layout: bifluidPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 2, resource: { buffer: particlesBuf } }
        ]
      });
    }

    let updateGridGroup = updateGridGroups.get(velocityView);
    if (!updateGridGroup) {
      updateGridGroup = device.createBindGroup({
        layout: updateGridPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 3, resource: { buffer: gridAtomicBuf } },
          { binding: 4, resource: { buffer: gridVelBuf } },
          { binding: 9, resource: velocityView },
          { binding: 10, resource: solidView },
          { binding: 11, resource: { buffer: strokeBuf } },
          { binding: 12, resource: linSampler }
        ]
      });
      updateGridGroups.set(velocityView, updateGridGroup);
    }
    return updateGridGroup;
  }

  function dropWave(x, y) {
    const ux = Number.isFinite(x) ? Math.min(0.88, Math.max(0.12, x)) : 0.5;
    const uy = Number.isFinite(y) ? Math.min(0.76, Math.max(0.12, y)) : 0.24;
    pendingDrop = { x: ux * 1.6, y: uy };
  }

  function update(pass, velocityView, solidView, strokesBuffer, strokeCount, config, dt, time, reset, canvas, colors, solidActive) {
    if (!config || !config.mpmEnabled) {
      enabled = false;
      activeCount = 0;
      return;
    }

    const tier = QUALITY_TIERS[config.quality] ?? QUALITY_TIERS.standard;
    const requested = Math.floor(config.mpmCount ?? tier.defaultCount);
    const count = Math.min(tier.maxCount, maxMpmParticles, Math.max(1024, requested));
    const wall = config.mpmMaterial === 6;
    const matId = wall ? 2 : Math.max(0, Math.min(5, Math.floor(config.mpmMaterial ?? 0)));
    const isBi = matId >= 4, snow = matId === 3, bodies = matId === 1 ? JELLY_BODIES : 1;

    const glass = config.mpmTank === 1 && [0, 2, 5].includes(matId) && !wall;

    let targetW = tier.gridW;
    let targetH = tier.gridH;
    if (glass || wall || snow) { // the neck, the mortar and the snowman need a fine grid
      [targetW, targetH] = config.quality === "eco" ? [256, 160] : config.quality === "ultra" ? [384, 240] : [352, 220];
    } else if (isBi) {
      if (config.quality === "eco") {
        targetW = 192; targetH = 120;
      } else if (config.quality === "ultra") {
        targetW = count >= 262144 ? 384 : 320;
        targetH = count >= 262144 ? 240 : 200;
      } else {
        targetW = count >= 262144 ? 352 : 288;
        targetH = count >= 262144 ? 220 : 180;
      }
    }

    const bifluidStyle = Math.max(0, Math.min(1, Math.floor(config.mpmBifluidStyle ?? 0)));
    const bifluidTheme = Math.max(0, Math.min(3, Math.floor(config.mpmBifluidTheme ?? 0)));
    const [splatW, splatH] = splatSize(isBi, matId, count, glass);
    drawsMap = !isBi || bifluidStyle === 0;

    ensureBaseResources();
    ensureSurfaceResources(splatW, splatH * bodies);
    ensureParticleBuffer(count);
    ensureGridBuffers(targetW, targetH, bodies);

    const strokeBuf = strokesBuffer?.buffer ?? strokesBuffer ?? emptyStrokesBuf;
    const updateGridGroup = ensureBindGroups(velocityView, solidView, strokeBuf);

    const matChanged = (matId !== currentMatId || glass !== hourglass || wall !== (build === 2)) && initializedCount > 0;
    hourglass = glass;
    const countChanged = (isBi || bodies > 1) && count !== activeCount && initializedCount > 0;
    currentMatId = matId;
    activeCount = count;
    enabled = true;

    const needsFullSeed = !!reset || initializedCount === 0 || matChanged || countChanged;
    const wetness = matId === 2 && !wall ? config.mpmWetness ?? 0 : 0;
    if (needsFullSeed) build = wall ? 2 : snow ? 3 : wetness > 0 && !glass ? 1 : 0;
    const initFrom = needsFullSeed ? 0 : initializedCount;
    const needsSeedDispatch = needsFullSeed || count > initializedCount;

    const dtClamped = Math.min(Math.max(dt || 0, 0), 1 / 60);
    // Water runs 2 extra substeps; high-resolution bifluid uses 8..12 substeps for crisp CFL stability.
    const leastSteps = isBi || glass || wall || snow
      ? (config.quality === "eco" ? 8 : config.quality === "ultra" ? 12 : 10)
      : (matId === 0 ? tier.substeps + 2 : tier.substeps);
    const stiffness = Math.min(3, Math.max(.25, config.mpmStiffness ?? 1.0));
    const substeps = Math.max(leastSteps, Math.ceil(Math.sqrt((wall ? WALL_STIFFNESS / .72 : STIFFNESS_SPEED[matId]) * stiffness / .44) * gridH / 60 - .01));
    const dtSub = dtClamped / substeps;
    const dx = 1.0 / gridH;
    const invDx = gridH;
    // Grid-aware explicit CFL wave-speed ceiling so stiffness never explodes on any grid tier.
    const refDtSub = Math.max(dtSub, (1 / 60) / substeps);
    const c2Cap = 0.44 * (dx / refDtSub) * (dx / refDtSub);

    const gravityScale = matId === 0 ? 3.2 : matId === 4 ? 1.45 : matId === 5 ? 0.65 : 2.1;
    const lean = (config.mpmSway ?? 0) * SWAY[matId][0] * Math.sin(time * SWAY[matId][1]) * (.8 + .2 * Math.sin(time * .23));
    const every = !solidActive && !wall && !snow ? config.mpmTurn ?? 0 : 0; // an obstacle cannot turn with the tank; the wall is rebuilt instead
    const { angle, done } = turnOver(time, every);
    turning = angle > 0;
    const layers = matId === 2 && turning ? Math.min(1, (time - (done + 1) * every) / LAYER_SECONDS) : 0;
    if (needsFullSeed || turned.every !== every) turned = { every, done };
    const runTurn = done !== turned.done;
    turned = { every, done };
    // The two liquids stay in their tank while it turns: gravity is weak meanwhile. The others slide and splash.
    const fall = (config.mpmGravity ?? 1.0) * gravityScale * (isBi ? 1 - .9 * Math.sin(angle) : 1);
    const gravityX = fall * Math.sin(lean + angle);
    const gravityY = fall * Math.cos(lean + angle);
    const safeStrokeCount = Math.min(256, Math.max(0, Math.floor(strokeCount ?? 0)));

    const dpr = canvas.width / (canvas.clientWidth || canvas.width || 1);
    // Resolution-independent particle radius for bifluid (scales with actual projected 16:10 pixel area,
    // eliminating dark gaps at 1440p/4K while keeping isolated droplets sharp).
    const densityScale = Math.sqrt(65536 / count);
    const grainRadiusPx = isBi
      ? bifluidRadiusPx(canvas.width, canvas.height, count, matId, bifluidStyle)
      : (config.mpmGrainSize ?? (hourglass ? 2.4 : 3.6)) * dpr * Math.min(1.35, Math.max(0.75, densityScale));

    // The wall lives in rounds: the ball waits, flies, then everything goes back to its place.
    const aiming = wall && !!config.drawing, aim = config.brush ?? [0, 0];
    let wallAction = 0, gathering = [0, 0], grip = 3;
    if ((wall || snow) && needsFullSeed) wallClock = { start: time, round: 0, thrown: false };
    if ((wall || snow) && dtSub > 0) {
      const every = config.mpmRebuild ?? 0, since = time - wallClock.start, round = every ? Math.floor(since / every) : 0;
      const at = since - round * every, progress = t => Math.max(0, (t - every) / WALL_GATHER + 1);
      let thrown = wallClock.thrown;
      if (round !== wallClock.round) { wallAction = 4; thrown = false; }
      else if (every && progress(at) > 0) { wallAction = 3; gathering = [progress(at - dtClamped), progress(at)]; }
      else if (snow) grip = at < SNOW_WAIT ? 3 : .1;
      else if (aiming) thrown = true;
      else if (at < WALL_WAIT) wallAction = thrown ? 0 : 1;
      else if (!thrown) { wallAction = 2; thrown = true; }
      wallClock = { ...wallClock, round, thrown };
    }
    dusty = (wall || snow) && (config.mpmDust ?? 0) > 0;
    shaded = (matId === 2 || matId === 3) && (config.mpmShadow ?? 0) > 0;

    let runDrop = false;
    let dropStart = 0;
    let dropCount = 0;
    let dropX = 0.8;
    let dropY = 0.24;
    if (pendingDrop && !needsFullSeed) {
      runDrop = true;
      dropCount = Math.max(1024, Math.min(count, Math.floor(count * 0.22)));
      dropStart = dropCursor % count;
      if (bodies > 1) {
        const body = dropCounter % bodies;
        dropStart = body ? Math.ceil(jellyShares[body - 1] * count) : 0;
        dropCount = Math.ceil(jellyShares[body] * count) - dropStart;
      }
      dropCursor = (dropStart + dropCount) % count;
      dropX = pendingDrop.x;
      dropY = pendingDrop.y;
      dropCounter = (dropCounter + 1) & 0xffff;
      pendingDrop = null;
    } else if (needsFullSeed) {
      pendingDrop = null;
      dropCursor = 0;
      dropCounter = (dropCounter + 1) & 0xffff;
    }

    const brushRadius = (config.radius ?? 4) / 100;
    const brushForce = config.force ?? 1.0;
    const tunnel = config.tunnel ? 1 : 0;
    const inflow = config.inflow ?? 70;
    const phaseShift = (config.phase ?? 0) / 360;
    const sunX = config.sunX ?? 0.50;
    const sunY = config.sunY ?? 0.27;
    const saturation = config.saturation ?? 1.0;
    const exposure = config.exposure ?? 1.0;
    const windCoupling = tunnel ? (config.mpmWindCoupling ?? 1.4) : 0.0;
    const opacity = config.mpmOpacity ?? 0.96;

    const visibleTop = Math.max(0, 1.0 - Math.min(1.0, 1.6 / Math.max(canvas.width / Math.max(1, canvas.height), 0.1)));
    uData.set([
      dtSub, time, count, initFrom,
      gridW, gridH, dx, invDx,
      matId, gravityY, stiffness, safeStrokeCount,
      canvas.width, canvas.height, brushRadius, brushForce,
      tunnel, solidActive ? 1 : 0, inflow, phaseShift,
      sunX, sunY, dropStart, dropCount,
      dropX, dropY, dropCounter, visibleTop,
      splatW, splatH, grainRadiusPx, saturation,
      exposure, windCoupling, opacity, c2Cap
    ], 0);

    if (colors && colors.length >= 32) {
      uData.set(colors.subarray ? colors.subarray(0, 32) : colors.slice(0, 32), 36);
    } else {
      uData.set(DEFAULT_PALETTE, 36);
    }
    const aspect = canvas.width / canvas.height, shape = hourglass ? glassShape(aspect, visibleTop, dx, isBi) : [0, 0, 0], fill = hourglass ? glassFill(isBi) : [build, 0];
    const area = hourglass ? glassArea(shape, fill) : isBi ? 1.6 * seededFill(matId, dx, visibleTop) : build === 2 ? wallArea(visibleTop) : snow ? snowArea(visibleTop) : seededArea(matId, visibleTop, build === 1);
    uData.set([gravityX, bifluidTheme, isBi ? 1.6 * count / (splatW * splatH * area * (hourglass ? GLASS_PRESS : 1)) : 0, (config.mpmTension ?? 0) * dtClamped], 68);
    // Far enough for the corners to stay in the picture.
    const halfW = .8 * Math.min(1, aspect / 1.6), halfH = .5 * (1 - visibleTop), c = Math.abs(Math.cos(angle)), s = Math.sin(angle);
    const slope = Math.sin((config.mpmFriction ?? 30) * Math.PI / 180);
    const [w, h] = hourglass ? [shape[0] + .03, shape[2] + .04] : [halfW, halfH];
    const distance = angle ? Math.max(1, (w * c + h * s) / halfW, (w * s + h * c) / halfH) : 1;
    uData.set([
      Math.cos(angle), s, distance, (1 + visibleTop) / 2,
      layers, done, count * dx * dx / area, 1 - Math.exp(-KEEP_VOLUME_RATE * dtSub),
      ...shape, wetness,
      ...fill, Math.sqrt(2 / 3) * 2 * slope / (3 - slope), (wall ? WALL_HOLD * (config.mpmSolid ?? 1) : snow ? SNOW_HOLD * (config.mpmSolid ?? 1) : wetness * WET_HOLD) / stiffness,
      wall ? BALL_AREA / area : 0, wallAction, ...gathering,
      aim[0] * 1.6, aim[1], aiming ? 1 : 0, dusty ? config.mpmDust : 0,
      shaded ? config.mpmShadow : 0, grip, bodies, 0,
      matId === 0 && !hourglass ? config.mpmRoom ?? 0 : 0, 0, 0, 0
    ], 72);
    device.queue.writeBuffer(paramsBuf, 0, uData);

    const particleWG = Math.ceil(count / 128);
    const clearGridWG = Math.ceil((gridW * gridRows * 3) / 256);
    const gridWGX = Math.ceil(gridW / 8);
    const gridWGY = Math.ceil(gridRows / 8);

    if (needsSeedDispatch) {
      pass.setPipeline(seedPipe);
      pass.setBindGroup(0, seedGroup);
      pass.dispatchWorkgroups(particleWG);
      initializedCount = count;
    }

    if (runDrop) {
      pass.setPipeline(dropPipe);
      pass.setBindGroup(0, dropGroup);
      pass.dispatchWorkgroups(Math.ceil(dropCount / 128));
    }

    if (hourglass ? matId === 2 && dtSub > 0 : layers > 0 && time - (done + 1) * every < LAYER_SECONDS + .1) {
      layerGroup ??= device.createBindGroup({
        layout: layerSandPipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: paramsBuf } }, { binding: 1, resource: { buffer: particlesBuf } }]
      });
      pass.setPipeline(layerSandPipe);
      pass.setBindGroup(0, layerGroup);
      pass.dispatchWorkgroups(particleWG);
    }

    if (wallAction) {
      wallGroup ??= device.createBindGroup({
        layout: tendWallPipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: paramsBuf } }, { binding: 1, resource: { buffer: particlesBuf } }]
      });
      pass.setPipeline(tendWallPipe);
      pass.setBindGroup(0, wallGroup);
      pass.dispatchWorkgroups(particleWG);
    }

    if (runTurn) {
      turnGroup ??= device.createBindGroup({
        layout: turnParticlesPipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: paramsBuf } }, { binding: 1, resource: { buffer: particlesBuf } }]
      });
      pass.setPipeline(turnParticlesPipe);
      pass.setBindGroup(0, turnGroup);
      pass.dispatchWorkgroups(particleWG);
      mapFresh = false;
    }

    if (dtSub > 0 && isBi && mapFresh && !needsSeedDispatch && !runDrop) {
      const { textures: [{ width, height }], gather, border, particles } = ensureTension();
      for (const [pipe, group, ...size] of [[gatherSharePipe, gather, Math.ceil(width / 8), Math.ceil(height / 8)],
        [borderPullPipe, border, Math.ceil(width / 8), Math.ceil(height / 8)], [pullParticlesPipe, particles, particleWG]]) {
        pass.setPipeline(pipe);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(...size);
      }
    }

    if (dtSub > 0 && wallAction !== 3) {
      const tiled = config._mpmTiled ?? count >= TILED_MIN; // the bench forces either path
      if (tiled) {
        ensureTileResources(solidView);
        const sort = (pipe, group, n) => { pass.setPipeline(pipe); pass.setBindGroup(0, group); pass.dispatchWorkgroups(n); };
        sort(clearTilesPipe, tileGroups.clear, Math.ceil((Math.ceil(gridW / 4) * Math.ceil(gridRows / 4) + 256) / 256));
        sort(countTilesPipe, tileGroups.count, particleWG);
        sort(scanTileRowPipe, tileGroups.row, Math.ceil(gridRows / 4));
        sort(scanTileRowsPipe, tileGroups.rows, 1);
        sort(orderByTilePipe, tileGroups.order, particleWG);
      }
      for (let step = 0; step < substeps; step++) {
        pass.setPipeline(clearGridPipe);
        pass.setBindGroup(0, clearGridGroup);
        pass.dispatchWorkgroups(clearGridWG);

        pass.setPipeline(tiled ? p2gTiledPipe : p2gPipe);
        pass.setBindGroup(0, tiled ? tileGroups.p2g : p2gGroup);
        pass.dispatchWorkgroups(particleWG);

        pass.setPipeline(updateGridPipe);
        pass.setBindGroup(0, updateGridGroup);
        pass.dispatchWorkgroups(gridWGX, gridWGY);

        pass.setPipeline(tiled ? g2pTiledPipe : g2pPipe);
        pass.setBindGroup(0, tiled ? g2pTiledGroup : g2pGroup);
        pass.dispatchWorkgroups(particleWG);
      }
      if (tiled) {
        pass.setPipeline(putBackPipe);
        pass.setBindGroup(0, tileGroups.putBack);
        pass.dispatchWorkgroups(particleWG);
      }
    }

    if (dtSub > 0 && dusty) {
      const { raise, gather } = ensureDust();
      pass.setPipeline(raiseDustPipe);
      pass.setBindGroup(0, raise);
      pass.dispatchWorkgroups(particleWG);
      pass.setPipeline(gatherDustPipe);
      pass.setBindGroup(0, gather);
      pass.dispatchWorkgroups(DUST_SIZE[0] / 8, DUST_SIZE[1] / 8);
    }

    // Refresh the surface map when the matter moved.
    if (dtSub > 0 || needsSeedDispatch || runDrop) mapFresh = false;
    if (!mapFresh) {
      mapFresh = true;
      borderFresh = false;
      const clearSplatWG = Math.ceil((splatW * splatH * bodies * 4) / 256);
      const splatWGX = Math.ceil(splatW / 8);
      const splatWGY = Math.ceil(splatH * bodies / 8);

      pass.setPipeline(clearSplatPipe);
      pass.setBindGroup(0, clearSplatGroup);
      pass.dispatchWorkgroups(clearSplatWG);

      pass.setPipeline(splatPipe);
      pass.setBindGroup(0, splatGroup);
      pass.dispatchWorkgroups(particleWG);

      pass.setPipeline(resolveSplatPipe);
      pass.setBindGroup(0, resolveSplatGroup);
      pass.dispatchWorkgroups(splatWGX, splatWGY);

      pass.setPipeline(blurHPipe);
      pass.setBindGroup(0, blurHGroup);
      pass.dispatchWorkgroups(splatWGX, splatWGY);

      pass.setPipeline(blurVPipe);
      pass.setBindGroup(0, blurVGroup);
      pass.dispatchWorkgroups(splatWGX, splatWGY);

      if (bodies > 1) {
        widenGroups ??= [[widenHPipe, surfaceViewA, surfaceViewB], [widenVPipe, surfaceViewB, surfaceViewA]].map(([pipe, from, to]) => [pipe, device.createBindGroup({
          layout: pipe.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: paramsBuf } }, { binding: 7, resource: from }, { binding: 8, resource: to }]
        })]);
        for (const [pipe, group] of widenGroups) {
          pass.setPipeline(pipe);
          pass.setBindGroup(0, group);
          pass.dispatchWorkgroups(splatWGX, splatWGY);
        }
      }
    }
    if ((isBi && drawsMap || matId === 0) && !borderFresh) {
      borderFresh = true;
      for (const [pipe, group] of ensureBorder().passes) {
        pass.setPipeline(pipe);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(Math.ceil(splatW / 8), Math.ceil(splatH / 8));
      }
    }
    // Every time, for the sun and the colours can change while the matter waits.
    if (isBi && drawsMap) {
      const { passes, size } = ensureLiquidLight();
      for (const [pipe, group] of passes) {
        pass.setPipeline(pipe);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(...size);
      }
    }
  }

  function drawGlass(pass) {
    glassGroup ??= device.createBindGroup({ layout: glassPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: paramsBuf } }] });
    pass.setPipeline(glassPipe);
    pass.setBindGroup(0, glassGroup);
    pass.draw(3);
  }

  // The height map of the grains, before the picture itself. True if a pass was added.
  function prepareDraw(encoder, size, timestampWrites) {
    if (!isActive() || !shaded) {
      if (heights) { heights.texture.destroy(); heights = null; grainsGroup = null; }
      return false;
    }
    if (heights?.texture.width !== size[0] || heights.texture.height !== size[1]) {
      heights?.texture.destroy();
      const texture = device.createTexture({ label: "mpmHeights", size, format: "r16float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      heights = { texture, view: texture.createView(), group: null };
      grainsGroup = null;
    }
    if (!grainsGroup || !heights.group) heights.group = device.createBindGroup({
      layout: heightPipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: paramsBuf } }, { binding: 2, resource: { buffer: particlesBuf } }]
    });
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: heights.view, clearValue: [-1000, 0, 0, 0], loadOp: "clear", storeOp: "store" }],
      ...(timestampWrites ? { timestampWrites } : {})
    });
    pass.setPipeline(heightPipe);
    pass.setBindGroup(0, heights.group);
    pass.draw(6, activeCount);
    pass.end();
    return true;
  }

  // ink = the fluid's ink, for the dust in front of the grains.
  function draw(pass, ink) {
    if (!enabled || !activeCount || !particlesBuf) {
      return;
    }
    if (currentMatId === 3) drawGlass(pass);
    if (turning && !hourglass && !(currentMatId <= 1 || currentMatId >= 4 && drawsMap)) drawGlass(pass);
    if (currentMatId === 0) {
      if (!waterGroup) return;
      pass.setPipeline(waterPipe);
      pass.setBindGroup(0, waterGroup);
      pass.draw(3);
    } else if (currentMatId === 1) {
      if (!jellyGroup) return;
      pass.setPipeline(jellyPipe);
      pass.setBindGroup(0, jellyGroup);
      pass.draw(3);
    } else if (currentMatId >= 4 && drawsMap) {
      if (!bifluidSurfaceGroup) return;
      pass.setPipeline(bifluidSurfacePipe);
      pass.setBindGroup(0, bifluidSurfaceGroup);
      pass.draw(3);
    } else if (currentMatId >= 4) {
      if (!bifluidGroup) return;
      pass.setPipeline(bifluidPipe);
      pass.setBindGroup(0, bifluidGroup);
      pass.draw(6, activeCount);
    } else {
      const veil = dusty ? ink : surfaceViewA; // not read without dust
      if (!grainsGroup || grainsVeil !== veil) {
        grainsVeil = veil;
        grainsGroup = device.createBindGroup({
          layout: grainsPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: paramsBuf } },
            { binding: 2, resource: { buffer: particlesBuf } },
            { binding: 7, resource: surfaceViewA },
            { binding: 9, resource: veil },
            { binding: 12, resource: linSampler },
            { binding: 17, resource: heights?.view ?? surfaceViewA } // not read without shadows
          ]
        });
      }
      pass.setPipeline(grainsPipe);
      pass.setBindGroup(0, grainsGroup);
      pass.draw(6, activeCount);
    }
    if (hourglass) drawGlass(pass);
  }

  function isActive() {
    return enabled && activeCount > 0;
  }

  // Particle state (16 floats each: pos, vel, C, F, Jp, material, hue, mass) for the numerical bench.
  async function readParticles() {
    if (!isActive()) return null;
    const bytes = activeCount * 64;
    const copy = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(particlesBuf, 0, copy, 0, bytes);
    device.queue.submit([encoder.finish()]);
    await copy.mapAsync(GPUMapMode.READ);
    const data = new Float32Array(copy.getMappedRange().slice(0));
    copy.destroy();
    return data;
  }

  // For the fluid: push in xy, dust in z. Null for the scenes that raise none.
  const getDustView = () => isActive() && dusty && dust ? dust.view : null;

  // What a kept instant needs from this engine (see keepState in solver.js).
  // The surface is only drawn again when the matter moves, so a paused scene needs it too.
  const keep = () => isActive() ? {
    gpu: [[particlesBuf, initializedCount * 64], surfaceTexA, ...currentMatId === 0 ? [[gridVelBuf, gridW * gridRows * 16]] : [], ...dusty && dust ? [dust.texture] : []],
    memo: { initializedCount, activeCount, currentMatId, hourglass, build, wallClock, dropCursor, dropCounter, pendingDrop, mapFresh, turned }
  } : null;
  function recall(memo) { ({ initializedCount, activeCount, currentMatId, hourglass, build, wallClock, dropCursor, dropCounter, pendingDrop, mapFresh, turned } = memo); borderFresh = false; }

  return { update, prepareDraw, draw, dropWave, isActive, getDustView, readParticles, keep, recall };
}
