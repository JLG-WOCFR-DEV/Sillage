// Fluid-Guided Electric Arcs, Lichtenberg Plasma Discharges & Conductive Obstacle Coupling (WebGPU).
// Strictly lazy-allocated: when !config.lightningEnabled, allocates zero GPU buffers/textures,
// emits zero dispatches, isActive() returns false, and getForceView() returns null.

const MAX_ARCS = 8;
const SEGS_PER_ARC = 256;
const TOTAL_SEGS = MAX_ARCS * SEGS_PER_ARC; // 2048 BoltSeg records
const FORCE_W = 320;
const FORCE_H = 200;

// Default electric cyan-violet-white plasma palette (8 x vec4f) used if caller omits colors.
const defaultColors = new Float32Array([
  0.08, 0.14, 0.45, 1,
  0.14, 0.42, 0.96, 1,
  0.22, 0.78, 1.00, 1,
  0.58, 0.92, 1.00, 1,
  0.76, 0.54, 1.00, 1,
  0.52, 0.22, 0.95, 1,
  0.92, 0.78, 1.00, 1,
  0.30, 0.85, 0.98, 1
]);

const shaderCode = `
struct LightningParams {
  simCfg: vec4f,   // dt, time, intensity, rate
  boltCfg: vec4f,  // branches (1..5), solidActive (0|1), strokeCount, totalSegs (2048)
  gridCfg: vec4f,  // forceW (320), forceH (200), canvasW, canvasH
  viewCfg: vec4f,  // canvasAspect, tunnelShift, exposure, saturation
  lookCfg: vec4f,  // phaseShift, opacity, resetFlag, shape (0 = free arcs, 1 = plasma ball)
  colors: array<vec4f, 8>,
  fingers: array<vec4f, 4>, // plasma ball: place on the glass (domain), strength of the touch
}

// Exact 64-byte Stroke layout matching web/strokes.js & web/fluid.wgsl.
struct Stroke {
  seg: vec4f,
  force: vec4f,
  style: vec4f,
  tint: vec4f,
}

// 32-byte plasma bolt segment record.
// branchLvl encodes hierarchy & tip marker: 0 = trunk, 1 = primary fork, 2 = sub-fork;
// fractional +0.5 marks a branch tip for spark-node bloom.
struct BoltSeg {
  p0: vec2f,
  p1: vec2f,
  width: f32,
  intensity: f32,
  hue: f32,
  branchLvl: f32,
}

@group(0) @binding(0) var<uniform> cfg: LightningParams;
@group(0) @binding(1) var velocityTex: texture_2d<f32>;
@group(0) @binding(2) var dyeTex: texture_2d<f32>;
@group(0) @binding(3) var solidTex: texture_2d<f32>;
@group(0) @binding(4) var linSampler: sampler;
@group(0) @binding(5) var<storage, read> strokesBuf: array<Stroke>;
@group(0) @binding(6) var<storage, read_write> boltsRW: array<BoltSeg>;
@group(0) @binding(7) var<storage, read> boltsRO: array<BoltSeg>;
@group(0) @binding(8) var forceDstTex: texture_storage_2d<rgba16float, write>;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;
const ASPECT: vec2f = vec2f(1.6, 1.0);
const TRUNK_SEGS: u32 = 32u;
const FORK_SEGS: u32 = 8u;
const PRIMARY_FORKS: u32 = 12u;

fn hash1u(i: u32) -> f32 {
  var x = i;
  x = (x ^ (x >> 16u)) * 0x7feb352du;
  x = (x ^ (x >> 15u)) * 0x846ca68bu;
  return f32(x ^ (x >> 16u)) / 4294967296.0;
}

fn hashSigned(i: u32) -> f32 {
  return hash1u(i) * 2.0 - 1.0;
}

fn sampleSolid(uv: vec2f) -> vec4f {
  return textureSampleLevel(solidTex, linSampler, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0);
}

fn sampleDyeCond(uv: vec2f) -> f32 {
  let d = textureSampleLevel(dyeTex, linSampler, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0);
  return clamp(dot(d.rgb, vec3f(0.35, 0.45, 0.35)) + d.a * 0.35, 0.0, 2.0);
}

fn sampleVelocity(uv: vec2f) -> vec2f {
  if (cfg.boltCfg.y > 0.5 && sampleSolid(uv).g <= 0.0) {
    return vec2f(0.0);
  }
  let halfCell = 0.5 / vec2f(textureDimensions(velocityTex));
  let q = clamp(uv, vec2f(0.0), vec2f(1.0));
  let vx = textureSampleLevel(velocityTex, linSampler, q - vec2f(halfCell.x, 0.0), 0.0).x;
  let vy = textureSampleLevel(velocityTex, linSampler, q - vec2f(0.0, halfCell.y), 0.0).y;
  return vec2f(vx, vy) / vec2f(320.0, 200.0);
}

fn samplePalette(phase: f32) -> vec3f {
  let u = fract(phase) * 8.0;
  let idx = min(u32(u), 7u);
  return mix(cfg.colors[idx].rgb, cfg.colors[(idx + 1u) % 8u].rgb, smoothstep(0.0, 1.0, fract(u)));
}

// One jag of a bolt: it slides from one random place to the next, so the bolt writhes instead of being redrawn.
fn writhe(seed: u32, speed: f32) -> f32 {
  return wave(cfg.simCfg.y * speed + 16.0 * hash1u(seed + 57u), seed);
}

// Smooth 1D fractal midpoint noise in [-1, 1] for crackling plasma displacements. Small jags move faster than large ones.
fn fractalJag(u: f32, seed: u32) -> f32 {
  var speed = 0.8;
  var acc = 0.0;
  var amp = 0.55;
  var freq = 4.0;
  for (var oct = 0u; oct < 4u; oct++) {
    let x = u * freq;
    let i0 = u32(floor(x));
    let f = fract(x);
    let blend = f * f * (3.0 - 2.0 * f);
    let n0 = writhe(seed + oct * 997u + i0 * 131u, speed);
    let n1 = writhe(seed + oct * 997u + (i0 + 1u) * 131u, speed);
    acc += mix(n0, n1, blend) * amp;
    amp *= 0.52;
    freq *= 2.05;
    speed *= 1.7;
  }
  return acc;
}

// Compute conductive dye gradient perpendicular to a bolt axis so arcs hug dense dye channels.
fn dyeAttractOffset(p: vec2f, perpUv: vec2f) -> f32 {
  let stepD = 0.024;
  let cPlus = sampleDyeCond(p + perpUv * stepD);
  let cMinus = sampleDyeCond(p - perpUv * stepD);
  return clamp((cPlus - cMinus) * 0.065, -0.055, 0.055);
}

// Compute pair of high-voltage endpoints (anchorA, anchorB) for a given arc slot.
fn resolveArcAnchors(arcId: u32, strikeTick: u32, simTime: f32) -> vec4f {
  let strokeCount = u32(cfg.boltCfg.z + 0.5);
  let hasSolid = cfg.boltCfg.y > 0.5;
  let fa = f32(arcId);
  let sBase = arcId * 4099u + strikeTick * 7919u + 17u;

  // Autonomous drifting electrodes across the domain as baseline.
  let angA = fa * 0.785398 + simTime * (0.28 + 0.05 * fa) + hash1u(sBase + 1u) * 0.55;
  let angB = angA + PI * (0.75 + 0.5 * hash1u(sBase + 2u));
  var pA = vec2f(0.5 + 0.36 * cos(angA), 0.5 + 0.34 * sin(angA));
  var pB = vec2f(0.5 + 0.36 * cos(angB), 0.5 + 0.34 * sin(angB));

  // Couple directly to live strokes (brush pointer) and persistent elements (vortex/source/jet/blackhole).
  if (strokeCount >= 2u) {
    let idxA = arcId % strokeCount;
    let idxB = (arcId + 1u + (strikeTick % max(strokeCount - 1u, 1u))) % strokeCount;
    let sA = strokesBuf[idxA];
    let sB = strokesBuf[idxB];
    pA = sA.seg.zw;
    pB = sB.seg.zw;
  } else if (strokeCount == 1u) {
    let s0 = strokesBuf[0];
    pA = s0.seg.zw;
    // Arc radiates from the single brush/element toward a nearby perimeter/dye/solid anchor.
    let theta = fa * (TAU / 8.0) + hash1u(sBase + 5u) * 0.75 + simTime * 0.4;
    let reach = 0.22 + 0.22 * hash1u(sBase + 9u);
    pB = clamp(pA + vec2f(cos(theta) / ASPECT.x, sin(theta)) * reach, vec2f(0.03), vec2f(0.97));
  }

  // Conductive obstacle coupling: probe along the arc corridor and snap endpoint to solid boundary.
  if (hasSolid) {
    for (var probe = 1u; probe <= 6u; probe++) {
      let frac = f32(probe) / 6.0;
      let cand = mix(pA, pB, frac);
      let sol = sampleSolid(cand);
      if (sol.x > 0.5 || sol.g <= 0.022) {
        let nRaw = sol.ba;
        let nLen = length(nRaw);
        if (nLen > 1e-4) {
          pB = clamp(cand + (nRaw / nLen) * max(0.01 - sol.g, 0.0) / ASPECT, vec2f(0.02), vec2f(0.98));
        } else {
          pB = cand;
        }
        break;
      }
    }
  }

  return vec4f(clamp(pA, vec2f(0.02), vec2f(0.98)), clamp(pB, vec2f(0.02), vec2f(0.98)));
}

// Deterministic O(1) trunk vertex evaluator: fractal midpoint + velocity bend + dye attraction + solid wrap.
fn evalTrunkPos(t: f32, pA: vec2f, pB: vec2f, seed: u32) -> vec2f {
  let base = mix(pA, pB, t);
  let deltaPhys = (pB - pA) * ASPECT;
  let span = max(length(deltaPhys), 0.04);
  let dirPhys = deltaPhys / span;
  let perpPhys = vec2f(-dirPhys.y, dirPhys.x);
  let perpUv = perpPhys / ASPECT;

  let env = sin(clamp(t, 0.0, 1.0) * PI);
  let jag = fractalJag(t, seed) * min(span * 0.24, 0.16) * env;
  var pos = base + perpUv * jag;

  // Bend organically along local fluid velocity field.
  let vel = sampleVelocity(pos);
  pos += vel * (0.14 * env);

  // Pull toward high-conductivity dye channels.
  let dyePull = dyeAttractOffset(pos, perpUv);
  pos += perpUv * (dyePull * env);

  // Deflect around conductive solid interiors so arcs graze obstacle silhouettes cleanly.
  if (cfg.boltCfg.y > 0.5 && t > 0.04 && t < 0.96) {
    let sol = sampleSolid(pos);
    if (sol.g < 0.008) {
      let nRaw = sol.ba;
      let nLen = length(nRaw);
      if (nLen > 1e-4) {
        pos += (nRaw / nLen) * (0.012 - sol.g) / ASPECT;
      }
    }
  }

  return clamp(pos, vec2f(0.005), vec2f(0.995));
}

// Deterministic O(1) Lichtenberg fork vertex evaluator sprouting from a root point.
fn evalForkPos(s: f32, rootPos: vec2f, dirPhys: vec2f, forkLen: f32, seed: u32) -> vec2f {
  let perpPhys = vec2f(-dirPhys.y, dirPhys.x);
  let perpUv = perpPhys / ASPECT;
  let base = rootPos + (dirPhys / ASPECT) * (forkLen * s);
  let env = sin(clamp(s, 0.0, 1.0) * PI * 0.85);
  let jag = fractalJag(s * 1.35 + 0.17, seed) * (forkLen * 0.34) * env;
  var pos = base + perpUv * jag;

  let vel = sampleVelocity(pos);
  pos += vel * (0.11 * s);
  pos += perpUv * (dyeAttractOffset(pos, perpUv) * 0.75 * s);
  return clamp(pos, vec2f(0.005), vec2f(0.995));
}

// ---------------------------------------------------------------------------
// Plasma ball (shape 1). Unit ball, y down like the canvas, z towards the viewer. 16 filaments of 128 segments:
// 47 for the trunk, 1 for its foot on the glass, then 5 forks of 15 segments and their feet.
// ---------------------------------------------------------------------------
const FILAMENTS: u32 = 16u;
const HEART: f32 = 0.15; // radius of the electrode

fn ballFrame() -> vec3f { // centre and radius: the ball stays whole in a narrow or a very wide window
  let seen = min(1.0, 1.6 / max(cfg.viewCfg.x, 0.1)); // part of the height that shows
  return vec3f(0.8, 0.5 - 0.045 * seen, min(0.385 * seen, 0.46 * cfg.viewCfg.x));
}
fn wave(x: f32, seed: u32) -> f32 {
  let i = i32(floor(x));
  let f = fract(x);
  let a = hashSigned(seed + bitcast<u32>(i) * 131u);
  let b = hashSigned(seed + bitcast<u32>(i + 1) * 131u);
  return mix(a, b, f * f * f * (f * (f * 6.0 - 15.0) + 10.0));
}
struct Filament { dir: vec3f, power: f32, held: f32 }
// A filament is born low, climbs with the hot gas, dies near the top and starts again. A finger on the glass pulls it.
fn filamentOf(id: u32) -> Filament {
  let t = cfg.simCfg.y;
  let life = t * 0.040 * cfg.simCfg.w * (0.8 + 0.4 * hash1u(id * 71u + 5u)) + hash1u(id * 97u + 13u);
  let turn = u32(floor(life));
  let age = fract(life);
  let seed = id * 7919u + turn * 4099u + 31u;
  let height = mix(-0.92 + 1.15 * hash1u(seed), 0.97, age * age * (3.0 - 2.0 * age));
  let around = TAU * (f32(id) * 0.618034 + 0.25 * hash1u(seed + 3u)) + 0.7 * wave(t * 0.16, seed + 9u);
  let side = sqrt(max(1.0 - height * height, 0.0));
  var out: Filament;
  // Flattened towards the sides: seen end on, a filament is only a knot in front of the electrode.
  out.dir = normalize(vec3f(cos(around) * side, -height, sin(around) * side * 0.6));
  out.power = smoothstep(0.0, 0.04, age) * (1.0 - smoothstep(0.93, 1.0, age)) * (0.72 + 0.28 * wave(t * 1.7, seed + 21u));
  out.held = 0.0;
  let ball = ballFrame();
  var taken = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let finger = cfg.fingers[k];
    if (finger.z <= 0.001) { continue; }
    var spot = (finger.xy * ASPECT - ball.xy) / ball.z;
    let far = length(spot);
    let near = finger.z * (1.0 - smoothstep(1.15, 1.7, far));
    spot *= min(1.0, 0.97 / max(far, 1e-4));
    let goal = vec3f(spot, sqrt(max(1.0 - dot(spot, spot), 0.0)));
    let chosen = id % 8u == k;
    let pull = select(near * 0.72 * smoothstep(-0.1, 0.95, dot(out.dir, goal)), smoothstep(0.0, 0.6, near), chosen);
    let apart = vec3f(hashSigned(id * 31u + 1u), hashSigned(id * 31u + 2u), 0.0) * select(0.30, 0.035, chosen);
    out.dir = normalize(mix(out.dir, goal + apart, pull) + vec3f(1e-4, 0.0, 0.0));
    if (chosen) { out.power = max(out.power, near); out.held = near; }
    taken = max(taken, near);
  }
  // The current runs to the finger: the others weaken.
  out.power *= mix(1.0, select(0.55, 1.5, out.held > 0.0), taken);
  return out;
}
// Point of a filament at u (0 = electrode, 1 = glass), for a trunk or for a fork that turns towards its own foot.
fn filamentAt(u: f32, f: Filament, seed: u32, lean: vec3f, split: f32, forkSeed: u32) -> vec3f {
  let t = cfg.simCfg.y * (0.6 + 0.4 * cfg.simCfg.w);
  let dir = normalize(f.dir + lean * split);
  // It leaves the electrode a little lower than it lands: the hot gas lifts it on the way.
  let ray = normalize(mix(normalize(f.dir + vec3f(0.0, 0.40 * (1.0 - 0.7 * f.held), 0.0)), dir, smoothstep(0.0, 0.9, u)));
  let e1 = normalize(cross(f.dir, vec3f(0.23, 0.31, 0.92)));
  let e2 = cross(f.dir, e1);
  let free = smoothstep(0.0, 0.40, u) * (1.0 - 0.80 * smoothstep(0.65, 1.0, u)) * (1.0 - 0.60 * f.held);
  var bend = vec2f(wave(u * 2.7 - t * 0.55, seed), wave(u * 2.7 - t * 0.55 + 0.5, seed + 501u)) * 0.17
    + vec2f(wave(u * 6.9 - t * 1.2, seed + 77u), wave(u * 6.9 - t * 1.2 + 0.5, seed + 578u)) * 0.075
    + vec2f(wave(u * 13.0 - t * 2.2, seed + 151u), wave(u * 13.0 - t * 2.2 + 0.5, seed + 652u)) * 0.022;
  let own = vec2f(wave(u * 9.0 - t * 1.0, forkSeed), wave(u * 9.0 - t * 1.0 + 0.5, forkSeed + 333u)) * 0.10
    + vec2f(wave(u * 15.0 - t * 1.7, forkSeed + 41u), wave(u * 15.0 - t * 1.7 + 0.5, forkSeed + 374u)) * 0.018;
  let push = bend * free + own * min(split, 1.0) * (1.0 - 0.6 * smoothstep(0.8, 1.0, u));
  let p = ray * mix(HEART, 0.985, u) + e1 * push.x + e2 * push.y;
  return p * min(1.0, 0.985 / max(length(p), 1e-4));
}
fn ballToDomain(p: vec3f) -> vec2f {
  let ball = ballFrame();
  let uv = (ball.xy + p.xy * ball.z) / ASPECT;
  return uv + sampleVelocity(uv) * 0.10 * (1.0 - dot(p, p)); // the stirred gas carries the filaments
}
fn ballSegment(index: u32) -> BoltSeg {
  let none = BoltSeg(vec2f(0.0), vec2f(0.0), 0.0, 0.0, 0.0, 0.0);
  let id = index / 128u;
  let local = index % 128u;
  let f = filamentOf(id);
  if (id >= FILAMENTS || f.power < 0.01) { return none; }
  let seed = id * 12289u + 71u;
  let size = ballFrame().z / 0.385;
  let power = f.power * cfg.simCfg.z;
  if (local < 48u) {
    let foot = local == 47u;
    let u0 = select(f32(local) / 47.0, 1.0, foot);
    let u1 = select(f32(local + 1u) / 47.0, 1.0, foot);
    let a = filamentAt(u0, f, seed, vec3f(0.0), 0.0, 0u);
    let b = filamentAt(u1, f, seed, vec3f(0.0), 0.0, 0u);
    let depth = 0.66 + 0.34 * a.z; // the ones behind are dimmer
    if (foot) { return BoltSeg(ballToDomain(a), ballToDomain(a) + vec2f(1e-3, 0.0), size * (0.030 + 0.022 * f.held), power * depth, 1.0, -1.0); }
    return BoltSeg(ballToDomain(a), ballToDomain(b), size * (0.0023 + 0.0011 * f.held) * (1.0 + 0.25 * a.z), power * depth, u0, u1);
  }
  let fork = (local - 48u) / 16u;
  let piece = (local - 48u) % 16u;
  if (fork > 4u || f32(fork) >= round(cfg.boltCfg.x)) { return none; }
  // A fork comes and goes, and slides along its trunk.
  let clock = cfg.simCfg.y * 0.32 * cfg.simCfg.w + hash1u(seed + fork * 17u);
  let birth = u32(floor(clock));
  let age = fract(clock);
  let forkSeed = seed + fork * 2053u + birth * 389u;
  let alive = smoothstep(0.0, 0.12, age) * (1.0 - smoothstep(0.80, 1.0, age));
  if (alive < 0.02) { return none; }
  let start = 0.30 + 0.52 * hash1u(forkSeed + 5u) + 0.08 * age;
  let angle = TAU * hash1u(forkSeed + 7u);
  let e1 = normalize(cross(f.dir, vec3f(0.23, 0.31, 0.92)));
  let lean = (e1 * cos(angle) + cross(f.dir, e1) * sin(angle)) * (0.16 + 0.34 * hash1u(forkSeed + 11u)) * (1.0 - 0.6 * f.held);
  let foot = piece == 15u;
  let s0 = select(f32(piece) / 15.0, 1.0, foot);
  let s1 = select(f32(piece + 1u) / 15.0, 1.0, foot);
  let u0 = mix(start, 1.0, s0);
  let u1 = mix(start, 1.0, s1);
  let a = filamentAt(u0, f, seed, lean, s0 * (1.6 - 0.6 * s0), forkSeed);
  let b = filamentAt(u1, f, seed, lean, s1 * (1.6 - 0.6 * s1), forkSeed);
  let depth = 0.66 + 0.34 * a.z;
  if (foot) { return BoltSeg(ballToDomain(a), ballToDomain(a) + vec2f(1e-3, 0.0), size * 0.019, power * depth * alive * 0.6, 1.0, -1.0); }
  return BoltSeg(ballToDomain(a), ballToDomain(b), size * 0.0016, power * depth * alive * 0.62, u0, u1);
}

// ---------------------------------------------------------------------------
// Kernel 1: Build 2048 branching plasma bolt segments (bindings: 0, 1, 2, 3, 4, 5, 6)
// ---------------------------------------------------------------------------
@compute @workgroup_size(64)
fn buildArcs(@builtin(global_invocation_id) id: vec3u) {
  let segIdx = id.x;
  let totalSegs = u32(cfg.boltCfg.w + 0.5);
  if (segIdx >= totalSegs) {
    return;
  }

  if (cfg.lookCfg.w > 0.5) {
    boltsRW[segIdx] = ballSegment(segIdx);
    return;
  }

  let arcId = segIdx / 256u;
  let localIdx = segIdx % 256u;
  let simTime = cfg.simCfg.y;
  let intensityScale = clamp(cfg.simCfg.z, 0.2, 2.5);
  let rate = clamp(cfg.simCfg.w, 0.2, 3.0);
  let branchSetting = clamp(cfg.boltCfg.x, 1.0, 5.0);
  let strokeCount = u32(cfg.boltCfg.z + 0.5);

  // Each arc strikes in its own time. It lives about half a second: shorter strikes make the picture strobe.
  let arcRate = rate * (0.50 + 0.07 * f32(arcId));
  let phase = simTime * arcRate + f32(arcId) * 0.371;
  let strikeTick = u32(floor(phase));
  let life = fract(phase);

  // It lights up at once, trembles a little and dies out.
  let hasStroke = strokeCount > 0u;
  let duty = select(0.50, 0.90, hasStroke && arcId < min(strokeCount + 2u, 8u));
  if (life > duty) {
    boltsRW[segIdx] = BoltSeg(vec2f(0.0), vec2f(0.0), 0.0, 0.0, 0.0, 0.0);
    return;
  }

  let normLife = life / duty;
  let envFlash = smoothstep(0.0, 0.08, normLife) * (1.0 - normLife);
  let flicker = 0.82 + 0.16 * writhe(arcId * 977u + 5u, 9.0);
  let arcPower = envFlash * flicker * intensityScale;

  // Limit simultaneous autonomous arcs slightly when user isn't interacting so frame stays dramatic.
  let activeArcBudget = select(5u, 8u, hasStroke || branchSetting >= 3.5);
  if (arcId >= activeArcBudget || arcPower < 0.02) {
    boltsRW[segIdx] = BoltSeg(vec2f(0.0), vec2f(0.0), 0.0, 0.0, 0.0, 0.0);
    return;
  }

  let anchors = resolveArcAnchors(arcId, strikeTick, simTime);
  let pA = anchors.xy;
  let pB = anchors.zw;
  let span = length((pB - pA) * ASPECT);
  if (span < 0.02) {
    boltsRW[segIdx] = BoltSeg(vec2f(0.0), vec2f(0.0), 0.0, 0.0, 0.0, 0.0);
    return;
  }

  let trunkSeed = arcId * 12289u + strikeTick * 6151u + 71u;
  let arcHue = fract(0.28 + 0.11 * f32(arcId) + 0.08 * hash1u(trunkSeed + 3u) + cfg.lookCfg.x);

  var p0 = vec2f(0.0);
  var p1 = vec2f(0.0);
  var width = 0.0;
  var segInt = 0.0;
  var lvl = 0.0;

  if (localIdx < TRUNK_SEGS) {
    // Primary plasma trunk (32 connected segments).
    let t0 = f32(localIdx) / f32(TRUNK_SEGS);
    let t1 = f32(localIdx + 1u) / f32(TRUNK_SEGS);
    p0 = evalTrunkPos(t0, pA, pB, trunkSeed);
    p1 = evalTrunkPos(t1, pA, pB, trunkSeed);
    let taper = 0.82 + 0.28 * sin(t0 * PI);
    width = 0.0052 * taper * (0.85 + 0.25 * intensityScale);
    segInt = arcPower * 1.15;
    lvl = select(0.0, 0.5, localIdx == TRUNK_SEGS - 1u);
  } else if (localIdx < TRUNK_SEGS + PRIMARY_FORKS * FORK_SEGS) {
    // Primary Lichtenberg forks (12 forks x 8 segments = 96 segments).
    let fRel = localIdx - TRUNK_SEGS;
    let forkId = fRel / FORK_SEGS;
    let stepId = fRel % FORK_SEGS;
    let maxPrimary = u32(round(mix(2.0, 12.0, (branchSetting - 1.0) / 4.0)));

    if (forkId < maxPrimary) {
      let fSeed = trunkSeed + (forkId + 1u) * 2053u;
      let tRoot = 0.10 + 0.78 * hash1u(fSeed + 11u);
      let rootPos = evalTrunkPos(tRoot, pA, pB, trunkSeed);
      let trunkAhead = evalTrunkPos(min(tRoot + 0.04, 0.99), pA, pB, trunkSeed);
      let baseDir = normalize((trunkAhead - rootPos) * ASPECT + vec2f(1e-4, 0.0));
      let side = select(-1.0, 1.0, (forkId & 1u) == 0u);
      let forkAng = side * (0.38 + 0.62 * hash1u(fSeed + 19u));
      let ca = cos(forkAng);
      let sa = sin(forkAng);
      let dirPhys = vec2f(baseDir.x * ca - baseDir.y * sa, baseDir.x * sa + baseDir.y * ca);
      let forkLen = span * (0.16 + 0.26 * hash1u(fSeed + 29u));

      let s0 = f32(stepId) / f32(FORK_SEGS);
      let s1 = f32(stepId + 1u) / f32(FORK_SEGS);
      p0 = evalForkPos(s0, rootPos, dirPhys, forkLen, fSeed);
      p1 = evalForkPos(s1, rootPos, dirPhys, forkLen, fSeed);
      let decay = 1.0 - 0.68 * s0;
      width = 0.0030 * decay;
      segInt = arcPower * (0.72 * decay);
      lvl = select(1.0, 1.5, stepId == FORK_SEGS - 1u);
    }
  } else {
    // Secondary Lichtenberg sub-forks (16 sub-forks x 8 segments = 128 segments).
    let sRel = localIdx - (TRUNK_SEGS + PRIMARY_FORKS * FORK_SEGS);
    let subId = sRel / FORK_SEGS;
    let stepId = sRel % FORK_SEGS;
    let maxSub = u32(round(mix(0.0, 16.0, clamp((branchSetting - 1.5) / 3.5, 0.0, 1.0))));

    if (subId < maxSub) {
      let parentFork = subId % PRIMARY_FORKS;
      let pSeed = trunkSeed + (parentFork + 1u) * 2053u;
      let tRoot = 0.10 + 0.78 * hash1u(pSeed + 11u);
      let rootPos = evalTrunkPos(tRoot, pA, pB, trunkSeed);
      let trunkAhead = evalTrunkPos(min(tRoot + 0.04, 0.99), pA, pB, trunkSeed);
      let baseDir = normalize((trunkAhead - rootPos) * ASPECT + vec2f(1e-4, 0.0));
      let sideP = select(-1.0, 1.0, (parentFork & 1u) == 0u);
      let pAng = sideP * (0.38 + 0.62 * hash1u(pSeed + 19u));
      let pDir = vec2f(baseDir.x * cos(pAng) - baseDir.y * sin(pAng), baseDir.x * sin(pAng) + baseDir.y * cos(pAng));
      let pLen = span * (0.16 + 0.26 * hash1u(pSeed + 29u));

      let subSeed = pSeed + (subId + 1u) * 3571u;
      let sRoot = 0.28 + 0.45 * hash1u(subSeed + 7u);
      let subOrigin = evalForkPos(sRoot, rootPos, pDir, pLen, pSeed);
      let sideS = select(-1.0, 1.0, (subId & 1u) == 1u);
      let sAng = sideS * (0.45 + 0.65 * hash1u(subSeed + 13u));
      let sDir = vec2f(pDir.x * cos(sAng) - pDir.y * sin(sAng), pDir.x * sin(sAng) + pDir.y * cos(sAng));
      let sLen = pLen * (0.36 + 0.34 * hash1u(subSeed + 23u));

      let u0 = f32(stepId) / f32(FORK_SEGS);
      let u1 = f32(stepId + 1u) / f32(FORK_SEGS);
      p0 = evalForkPos(u0, subOrigin, sDir, sLen, subSeed);
      p1 = evalForkPos(u1, subOrigin, sDir, sLen, subSeed);
      let decay = 1.0 - 0.72 * u0;
      width = 0.0018 * decay;
      segInt = arcPower * (0.46 * decay);
      lvl = select(2.0, 2.5, stepId == FORK_SEGS - 1u);
    }
  }

  boltsRW[segIdx] = BoltSeg(p0, p1, width, segInt, arcHue, lvl);
}

// ---------------------------------------------------------------------------
// Kernel 2: Localized radial shockwave/thermal impulses into forceTex (320x200)
// (bindings: 0, 3, 4, 7, 8)
// ---------------------------------------------------------------------------
@compute @workgroup_size(8, 8)
fn arcImpulse(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(forceDstTex);
  if (any(id.xy >= dims)) {
    return;
  }

  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  if (cfg.boltCfg.y > 0.5) {
    let sol = sampleSolid(uv);
    if (sol.x > 0.5 || sol.g <= 0.0) {
      textureStore(forceDstTex, id.xy, vec4f(0.0));
      return;
    }
  }

  let intensityScale = clamp(cfg.simCfg.z, 0.2, 2.5);
  var impulse = vec2f(0.0);
  let rad = 0.048;
  let invR2 = 1.0 / (rad * rad);

  // Sample every 2nd trunk segment across all 8 arcs (128 segments total) for fast shockwave coupling.
  for (var arc = 0u; arc < 8u; arc++) {
    let baseIdx = arc * 256u;
    // Quick active check on first trunk segment of this arc.
    if (boltsRO[baseIdx].intensity < 0.04) {
      continue;
    }
    for (var s = 0u; s < 32u; s += 2u) {
      let seg = boltsRO[baseIdx + s];
      if (seg.intensity < 0.04) {
        continue;
      }
      let a = seg.p0 * ASPECT;
      let b = seg.p1 * ASPECT;
      let p = uv * ASPECT;
      let ab = b - a;
      let ab2 = max(dot(ab, ab), 1e-6);
      let proj = clamp(dot(p - a, ab) / ab2, 0.0, 1.0);
      let closest = a + ab * proj;
      let diff = p - closest;
      let d2 = dot(diff, diff);
      if (d2 < rad * rad * 4.0) {
        let d = sqrt(d2);
        let dir = select(vec2f(0.0, -1.0), diff / max(d, 1e-4), d > 1e-4);
        let tang = vec2f(-dir.y, dir.x);
        let falloff = exp(-d2 * invR2) * seg.intensity;
        // Radial acoustic shockwave + subtle rising thermal/magnetic swirl.
        impulse += (dir * 18.0 + tang * 4.5 + vec2f(0.0, -3.0)) * falloff;
      }
    }
  }

  impulse *= intensityScale * select(1.0, 0.10, cfg.lookCfg.w > 0.5); // the filaments of the ball never stop pushing
  let mag = length(impulse);
  let maxForce = 82.0 * min(intensityScale, 1.8);
  if (mag > maxForce) {
    impulse = impulse * (maxForce / mag);
  }

  textureStore(forceDstTex, id.xy, vec4f(impulse, 0.0, 0.0));
}

// ---------------------------------------------------------------------------
// Render Pass: Additive HDR Glowing Plasma Quads (bindings: 0, 7)
// ---------------------------------------------------------------------------
struct BoltVertOut {
  @builtin(position) clipPos: vec4f,
  @location(0) localCoord: vec2f,  // x in [-pad, segLen + pad], y in [-1, 1]
  @location(1) segMeta: vec4f,     // segLen, intensity, hue, branchLvl
}

@vertex
fn vsBolt(@builtin(vertex_index) vid: u32, @builtin(instance_index) inst: u32) -> BoltVertOut {
  let seg = boltsRO[inst];
  var res: BoltVertOut;

  if (seg.intensity <= 0.005 || seg.width <= 0.0) {
    res.clipPos = vec4f(2.0, 2.0, 0.0, 1.0);
    res.localCoord = vec2f(0.0);
    res.segMeta = vec4f(0.0);
    return res;
  }

  let corners = array<vec2f, 6>(
    vec2f(0.0, -1.0), vec2f(1.0, -1.0), vec2f(0.0, 1.0),
    vec2f(0.0, 1.0),  vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  let c = corners[vid];

  let p0Phys = seg.p0 * ASPECT;
  let p1Phys = seg.p1 * ASPECT;
  let dPhys = p1Phys - p0Phys;
  let segLen = max(length(dPhys), 1e-4);
  let axis = dPhys / segLen;
  let perp = vec2f(-axis.y, axis.x);

  // Generous corona envelope around the white-hot core.
  let onBall = cfg.lookCfg.w > 0.5;
  let halfCorona = select(max(seg.width * 5.8, 0.0075), select(seg.width * 22.0, seg.width, seg.branchLvl < 0.0), onBall);
  let along = mix(-halfCorona, segLen + halfCorona, c.x);
  let across = c.y * halfCorona;
  let worldPhys = p0Phys + axis * along + perp * across;
  let worldUv = worldPhys / ASPECT;

  let aspect = max(cfg.viewCfg.x, 0.1);
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
  let shift = vec2f(0.0, cfg.viewCfg.y);
  let ndc = (worldUv - 0.5 - shift) * vec2f(2.0, -2.0) / scale;

  res.clipPos = vec4f(ndc, 0.0, 1.0);
  res.localCoord = vec2f(along / halfCorona, c.y);
  res.segMeta = vec4f(segLen / halfCorona, seg.intensity, seg.hue, seg.branchLvl);
  return res;
}

@fragment
fn fsBolt(v: BoltVertOut) -> @location(0) vec4f {
  let segLenNorm = v.segMeta.x;
  let power = v.segMeta.y;
  let hue = v.segMeta.z;
  let branchLvl = v.segMeta.w;

  // Exact capsule distance in corona-normalized units.
  let clampedX = clamp(v.localCoord.x, 0.0, segLenNorm);
  let dx = v.localCoord.x - clampedX;
  let dy = v.localCoord.y;
  let dist = sqrt(dx * dx + dy * dy);
  if (dist > 1.0) {
    discard;
  }

  // White-hot plasma core + electric cyan/violet/palette HDR corona.
  let core = exp(-dist * dist * 46.0);
  let innerGlow = exp(-dist * 5.2);
  let outerCorona = pow(max(1.0 - dist, 0.0), 2.4) * 0.65;

  let palCol = samplePalette(hue);
  let electricCyan = vec3f(0.28, 0.82, 1.00);
  let electricViolet = vec3f(0.66, 0.34, 1.00);
  let coronaCol = mix(mix(electricCyan, electricViolet, fract(hue * 2.3)), palCol, 0.42);

  // Subtle plasma flicker along the filament.
  let shimmer = 0.94 + 0.06 * sin(cfg.simCfg.y * 31.0 + v.localCoord.x * 4.5 + hue * 19.0);

  // Bright spark node at branch tips (branchLvl fractional part ~ 0.5).
  let isTip = fract(branchLvl) > 0.25;
  var spark = 0.0;
  if (isTip) {
    let tipDx = v.localCoord.x - segLenNorm;
    let tipDist2 = tipDx * tipDx + dy * dy;
    spark = exp(-tipDist2 * 12.0) * 1.35;
  }

  var col = coronaCol * (innerGlow * 1.45 + outerCorona) + vec3f(1.0, 0.99, 1.0) * (core * 2.4 + spark);
  col *= power * shimmer;

  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  col = mix(vec3f(luma), col, cfg.viewCfg.w) * cfg.viewCfg.z;

  let alpha = clamp((core + innerGlow * 0.7 + outerCorona * 0.45 + spark * 0.5) * power * cfg.lookCfg.y, 0.0, 1.0);
  return vec4f(col, alpha);
}

// ---------------------------------------------------------------------------
// Plasma ball: filaments (the brightest one wins, so joints and crossings stay smooth), then the globe itself.
// ---------------------------------------------------------------------------
fn finish(c: vec3f) -> vec3f {
  let luma = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  return max(mix(vec3f(luma), c, cfg.viewCfg.w) * cfg.viewCfg.z, vec3f(0.0));
}
@fragment
fn fsFilament(v: BoltVertOut) -> @location(0) vec4f {
  let along = clamp(v.localCoord.x, 0.0, v.segMeta.x);
  let gap = length(vec2f(v.localCoord.x - along, v.localCoord.y));
  if (gap > 1.0) { discard; }
  let shift = cfg.lookCfg.x;
  let body = samplePalette(0.25 + shift);
  let tip = samplePalette(0.75 + shift);
  let fade = (1.0 - gap) * (1.0 - gap);
  if (v.segMeta.w < 0.0) {
    // The foot spreads on the glass.
    return vec4f(finish((tip * exp(-gap * gap * 5.0) * 1.1 + vec3f(1.0, 0.86, 0.90) * exp(-gap * gap * 60.0)) * fade * v.segMeta.y), 0.0);
  }
  let u = mix(v.segMeta.z, v.segMeta.w, along / max(v.segMeta.x, 1e-4));
  let hue = mix(body, tip, smoothstep(0.45, 1.0, u));
  let core = exp(-gap * gap * 700.0);
  let sheath = exp(-gap * 19.0);
  let haze = exp(-gap * 4.2) * fade;
  let shine = 1.0 + 0.5 * smoothstep(0.25, 0.0, u);
  return vec4f(finish((mix(hue, vec3f(1.0, 0.95, 1.0), 0.78) * core * 1.5 + hue * (sheath * 0.9 + haze * 0.55)) * v.segMeta.y * shine), 0.0);
}

struct GlobeOut { @builtin(position) clipPos: vec4f, @location(0) at: vec2f }
@vertex
fn vsGlobe(@builtin(vertex_index) vid: u32) -> GlobeOut {
  let ndc = vec2f(f32((vid << 1u) & 2u), f32(vid & 2u)) * 2.0 - 1.0;
  let aspect = max(cfg.viewCfg.x, 0.1);
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
  let uv = ndc * vec2f(0.5, -0.5) * scale + 0.5 + vec2f(0.0, cfg.viewCfg.y);
  let ball = ballFrame();
  return GlobeOut(vec4f(ndc, 0.0, 1.0), (uv * ASPECT - ball.xy) / ball.z);
}
fn softBox(p: vec2f, half: vec2f, soft: f32) -> f32 {
  let d = abs(p) - half;
  return (1.0 - smoothstep(-soft, soft, d.x)) * (1.0 - smoothstep(-soft, soft, d.y));
}
@fragment
fn fsGlobe(v: GlobeOut) -> @location(0) vec4f {
  let q = v.at;
  let r = length(q);
  let shift = cfg.lookCfg.x;
  let t = cfg.simCfg.y;
  let gas = samplePalette(0.125 + shift);
  let body = samplePalette(0.25 + shift);
  let tip = samplePalette(0.75 + shift);
  let beat = min(cfg.simCfg.z, 1.6) * (0.94 + 0.06 * wave(t * 7.0, 5u));
  let edge = fwidth(r) * 1.2;
  let inBall = 1.0 - smoothstep(1.0 - edge, 1.0 + edge, r);
  // The base: a black cone, seen by the light it catches.
  let down = q.y - 0.90;
  let wide = 0.44 + 0.50 * smoothstep(0.0, 0.42, down) - 0.05 * down;
  let base = smoothstep(-0.004, 0.004, down + 0.045 * (q.x * q.x) / 0.19 - 0.0) * (1.0 - smoothstep(-0.006, 0.006, abs(q.x) - wide));
  // Light of the ball on the wall behind.
  var col = (gas * 0.16 + body * 0.035 + tip * 0.012) * beat * exp(-max(r - 1.0, 0.0) * 1.7) * (1.0 - inBall) * (1.0 - base);
  if (r < 1.0 + edge) {
    let z = sqrt(max(1.0 - r * r, 0.0));
    let glow = (gas * (0.10 + 0.34 * exp(-r * r * 4.0)) + body * 0.02 + tip * 0.018) * beat;
    let rim = pow(1.0 - z, 3.2);
    var inside = glow + mix(body, tip, 0.35) * rim * 0.42 * beat;
    // Two windows of the room on the glass.
    let n = q / (0.55 + 0.45 * z);
    let window = softBox(vec2f(n.x + 0.62 + 0.25 * n.y, n.y + 0.66), vec2f(0.13, 0.17), 0.02)
      * (1.0 - 0.8 * smoothstep(0.012, 0.004, abs(n.x + 0.62 + 0.25 * n.y)));
    inside += vec3f(0.62, 0.70, 0.90) * window * 0.20 + vec3f(0.7, 0.75, 1.0) * softBox(vec2f(n.x - 0.80, n.y - 0.62), vec2f(0.05, 0.12), 0.05) * 0.10;
    // Stem and electrode.
    let stem = (1.0 - smoothstep(0.036, 0.042, abs(q.x))) * smoothstep(0.10, 0.16, q.y);
    inside = mix(inside, body * (0.10 + 0.55 * pow(abs(q.x) / 0.042, 4.0)) * beat, stem * 0.8);
    let e = r / HEART;
    inside += mix(body, vec3f(1.0), 0.25) * exp(-max(e - 1.0, 0.0) * 1.7) * 0.75 * beat;
    let metal = 1.0 - smoothstep(1.0 - edge / HEART, 1.0 + edge / HEART, e);
    if (metal > 0.0) {
      let m = vec3f(q / HEART, sqrt(max(1.0 - e * e, 0.0)));
      let lit = 0.5 - 0.5 * m.y;
      inside = mix(inside, body * (0.16 + 0.30 * lit) * beat + mix(body, vec3f(1.0), 0.55) * pow(1.0 - m.z, 2.2) * 1.0 * beat
        + vec3f(0.9, 0.9, 1.0) * pow(max(dot(m, normalize(vec3f(-0.5, -0.6, 0.65))), 0.0), 40.0) * 0.5, metal);
    }
    col = mix(col, inside, inBall * (1.0 - base));
    col += mix(body, vec3f(1.0), 0.4) * exp(-pow((r - 0.994) / 0.007, 2.0)) * 0.34 * beat * (1.0 - base);
  }
  if (base > 0.0) {
    let side = q.x / wide;
    let top = exp(-pow((down + 0.045 * q.x * q.x / 0.19 - 0.012) / 0.012, 2.0));
    let sheen = exp(-pow((side + 0.45) / 0.16, 2.0)) * 0.7 + exp(-pow((side - 0.62) / 0.10, 2.0)) * 0.45;
    let near = 0.12 + exp(-max(down, 0.0) * 5.0);
    col = mix(col, vec3f(0.030, 0.030, 0.042) + (body * 0.50 + tip * 0.12) * (sheen * near + top * 0.9) * beat, base);
  }
  return vec4f(finish(col), 0.0);
}
`;

export async function makeLightning(device, format = "rgba16float") {
  const shader = device.createShaderModule({
    label: "Fluid-Guided Lightning & Lichtenberg Arcs",
    code: shaderCode
  });
  const diag = await shader.getCompilationInfo();
  const errs = diag.messages.filter(m => m.type === "error");
  if (errs.length) {
    throw new Error("lightning.wgsl: " + errs.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  }

  const additiveBlend = {
    color: { srcFactor: "src-alpha", dstFactor: "one" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }
  };

  const add = { srcFactor: "one", dstFactor: "one" }, brightest = { ...add, operation: "max" };
  const ballPipeline = (label, vertex, fragment, blend) => device.createRenderPipelineAsync({
    label, layout: ballLayout,
    vertex: { module: shader, entryPoint: vertex },
    fragment: { module: shader, entryPoint: fragment, targets: [{ format, blend: { color: blend, alpha: add } }] }
  });
  // The globe does not read the segments, but both passes share one bind group.
  const ballGroupLayout = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
    { binding: 7, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } }
  ] });
  const ballLayout = device.createPipelineLayout({ bindGroupLayouts: [ballGroupLayout] });

  const [buildPipeline, impulsePipeline, drawPipeline, globePipeline, filamentPipeline] = await Promise.all([
    device.createComputePipelineAsync({
      label: "lightningBuildArcs",
      layout: "auto",
      compute: { module: shader, entryPoint: "buildArcs" }
    }),
    device.createComputePipelineAsync({
      label: "lightningArcImpulse",
      layout: "auto",
      compute: { module: shader, entryPoint: "arcImpulse" }
    }),
    device.createRenderPipelineAsync({
      label: "lightningDrawBolts",
      layout: "auto",
      vertex: { module: shader, entryPoint: "vsBolt" },
      fragment: { module: shader, entryPoint: "fsBolt", targets: [{ format, blend: additiveBlend }] }
    }),
    ballPipeline("plasmaGlobe", "vsGlobe", "fsGlobe", add),
    ballPipeline("plasmaFilaments", "vsBolt", "fsFilament", brightest)
  ]);

  // Strictly lazy GPU resources (allocated only on first enabled update).
  let paramsBuffer = null;
  let sampler = null;
  let boltsBuffer = null;
  let forceTex = null;
  let forceView = null;
  let fallbackTex = null;
  let fallbackView = null;
  let fallbackStrokeBuf = null;

  const uniformData = new Float32Array(68); // 272 bytes

  let enabled = false;
  let lastSolid = null;
  let lastStrokesBuf = null;
  let ball = false;
  const fingers = Array.from({ length: 4 }, () => [0.5, 0.4, 0]);

  // Bind group caches.
  let buildGroups = new WeakMap(); // velRes -> WeakMap(dyeRes -> GPUBindGroup)
  let impulseGroup = null;
  let drawGroup = null;
  let ballGroup = null;

  function clearBindGroups() {
    buildGroups = new WeakMap();
    impulseGroup = null;
    drawGroup = null;
    ballGroup = null;
  }

  function ensureResources() {
    if (paramsBuffer) return;

    paramsBuffer = device.createBuffer({
      label: "lightningParams",
      size: 272,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });

    boltsBuffer = device.createBuffer({
      label: "lightningBoltSegs",
      size: TOTAL_SEGS * 32,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    });

    forceTex = device.createTexture({
      label: "lightningForceTex",
      size: [FORCE_W, FORCE_H],
      format: "rgba16float",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST
    });
    forceView = forceTex.createView();

    clearBindGroups();
  }

  function ensureFallbackTex() {
    if (!fallbackTex) {
      fallbackTex = device.createTexture({
        label: "lightningFallbackTex",
        size: [1, 1],
        format: "rgba16float",
        usage: GPUTextureUsage.TEXTURE_BINDING
      });
      fallbackView = fallbackTex.createView();
    }
    return fallbackView;
  }

  function ensureFallbackStrokes() {
    if (!fallbackStrokeBuf) {
      fallbackStrokeBuf = device.createBuffer({
        label: "lightningFallbackStrokes",
        size: 64,
        usage: GPUBufferUsage.STORAGE
      });
    }
    return fallbackStrokeBuf;
  }

  function getBuildGroup(velRes, dyeRes, solidRes, strokeBuf) {
    let byDye = buildGroups.get(velRes);
    if (!byDye) {
      byDye = new WeakMap();
      buildGroups.set(velRes, byDye);
    }
    let group = byDye.get(dyeRes);
    if (!group) {
      group = device.createBindGroup({
        layout: buildPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 1, resource: velRes },
          { binding: 2, resource: dyeRes },
          { binding: 3, resource: solidRes },
          { binding: 4, resource: sampler },
          { binding: 5, resource: { buffer: strokeBuf } },
          { binding: 6, resource: { buffer: boltsBuffer } }
        ]
      });
      byDye.set(dyeRes, group);
    }
    return group;
  }

  function getImpulseGroup(solidRes) {
    if (!impulseGroup) {
      impulseGroup = device.createBindGroup({
        layout: impulsePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 3, resource: solidRes },
          { binding: 4, resource: sampler },
          { binding: 7, resource: { buffer: boltsBuffer } },
          { binding: 8, resource: forceView }
        ]
      });
    }
    return impulseGroup;
  }

  function getDrawGroup() {
    if (!drawGroup) {
      drawGroup = device.createBindGroup({
        layout: drawPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 7, resource: { buffer: boltsBuffer } }
        ]
      });
    }
    return drawGroup;
  }

  // Fingers on the plasma ball: the mouse over it, the button held down, or several touches. Each one fades in and out.
  function followFingers(config, dt) {
    const held = [];
    if (config.drawing) held.push([config.brush[0], config.brush[1], 1]);
    for (const c of config.contacts ?? []) if (!c.released) held.push([c.end[0], c.end[1], 1]);
    if (!held.length && config._finger) held.push([...config._finger, 0.7]);
    const ease = 1 - Math.exp(-9 * dt);
    fingers.forEach((finger, i) => {
      const goal = held[i];
      if (goal) {
        const move = finger[2] < 0.02 ? 1 : 1 - Math.exp(-14 * dt);
        finger[0] += (goal[0] - finger[0]) * move; finger[1] += (goal[1] - finger[1]) * move;
      }
      finger[2] += ((goal?.[2] ?? 0) - finger[2]) * ease;
      uniformData.set(finger, 52 + i * 4);
    });
  }

  function update(
    pass,
    velocityView,
    dyeView,
    solidView,
    strokesBuffer,
    strokeCount,
    config,
    dt,
    time,
    reset,
    canvas,
    colors,
    solidActive
  ) {
    if (!config || !config.lightningEnabled) {
      enabled = false;
      for (const f of fingers) f[2] = 0;
      return;
    }

    enabled = true;
    ball = config.lightningMode === 1;
    ensureResources();

    const velRes = velocityView ?? ensureFallbackTex();
    const dyeRes = dyeView ?? ensureFallbackTex();
    const solidRes = solidView ?? ensureFallbackTex();
    const rawStrokeBuf = strokesBuffer?.buffer ?? strokesBuffer;
    const strokeBuf = rawStrokeBuf ?? ensureFallbackStrokes();
    const activeStrokeCount = rawStrokeBuf ? Math.max(0, Math.min(256, Math.floor(strokeCount ?? 0))) : 0;

    if (solidRes !== lastSolid) {
      lastSolid = solidRes;
      buildGroups = new WeakMap();
      impulseGroup = null;
    }
    if (strokeBuf !== lastStrokesBuf) {
      lastStrokesBuf = strokeBuf;
      buildGroups = new WeakMap();
    }

    const intensity = Math.max(0.2, Math.min(2.5, config.lightningIntensity ?? 1.2));
    const branches = Math.max(1, Math.min(5, config.lightningBranches ?? 3));
    const rate = Math.max(0.2, Math.min(3.0, config.lightningRate ?? 1.2));

    const cw = Math.max(1, canvas?.width || 1280);
    const ch = Math.max(1, canvas?.height || 800);
    const canvasAspect = cw / ch;
    const scaleY = Math.min(1.0, 1.6 / Math.max(canvasAspect, 0.1));
    const tunnelShift = config.tunnel ? (1.0 - scaleY) * 0.5 : 0.0;

    const exposure = config.exposure ?? 1.05;
    const saturation = config.saturation ?? 1.08;
    const phaseShift = (config.phase ?? 0) / 360;
    const opacity = Math.max(0, Math.min(1, config.lightningOpacity ?? 0.96));

    uniformData.set([
      dt, time, intensity, rate,
      branches, solidActive ? 1.0 : 0.0, activeStrokeCount, TOTAL_SEGS,
      FORCE_W, FORCE_H, cw, ch,
      canvasAspect, tunnelShift, exposure, saturation,
      phaseShift, opacity, reset ? 1.0 : 0.0, ball ? 1.0 : 0.0
    ], 0);
    if (reset) for (const f of fingers) f[2] = 0;
    if (ball) followFingers(config, dt);

    if (colors && colors.length >= 32) {
      uniformData.set(colors.subarray ? colors.subarray(0, 32) : colors.slice(0, 32), 20);
    } else {
      uniformData.set(defaultColors, 20);
    }
    device.queue.writeBuffer(paramsBuffer, 0, uniformData);

    // 1. Build 2048 branching plasma bolt segments guided by velocity, dye conductivity & solid obstacles.
    pass.setPipeline(buildPipeline);
    pass.setBindGroup(0, getBuildGroup(velRes, dyeRes, solidRes, strokeBuf));
    pass.dispatchWorkgroups(Math.ceil(TOTAL_SEGS / 64));

    // 2. Write localized radial shockwave / thermal impulses into 320x200 rgba16float forceTex.
    pass.setPipeline(impulsePipeline);
    pass.setBindGroup(0, getImpulseGroup(solidRes));
    pass.dispatchWorkgroups(Math.ceil(FORCE_W / 8), Math.ceil(FORCE_H / 8));

    // Ensure render bind group is ready.
    getDrawGroup();
  }

  function draw(pass) {
    if (!enabled || !boltsBuffer || !drawGroup) {
      return;
    }
    if (ball) {
      ballGroup ??= device.createBindGroup({ layout: ballGroupLayout, entries: [
        { binding: 0, resource: { buffer: paramsBuffer } }, { binding: 7, resource: { buffer: boltsBuffer } }
      ] });
      pass.setBindGroup(0, ballGroup);
      pass.setPipeline(globePipeline);
      pass.draw(3);
      pass.setPipeline(filamentPipeline);
      pass.draw(6, TOTAL_SEGS);
      return;
    }
    pass.setPipeline(drawPipeline);
    pass.setBindGroup(0, drawGroup);
    pass.draw(6, TOTAL_SEGS);
  }

  function getForceView() {
    return enabled && forceView ? forceView : null;
  }

  function isActive() {
    return enabled && !!boltsBuffer;
  }

  // What a kept instant needs from this engine (see keepState in solver.js).
  const keep = () => isActive() ? { gpu: [boltsBuffer, forceTex], memo: {} } : null;
  function recall() {}

  return { update, draw, getForceView, isActive, keep, recall };
}
