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
  lookCfg: vec4f,  // phaseShift, opacity, resetFlag, spare
  colors: array<vec4f, 8>,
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

// Smooth 1D fractal midpoint noise in [-1, 1] for crackling plasma displacements.
fn fractalJag(u: f32, seed: u32) -> f32 {
  var acc = 0.0;
  var amp = 0.55;
  var freq = 4.0;
  for (var oct = 0u; oct < 4u; oct++) {
    let x = u * freq;
    let i0 = u32(floor(x));
    let f = fract(x);
    let blend = f * f * (3.0 - 2.0 * f);
    let n0 = hashSigned(seed + oct * 997u + i0 * 131u);
    let n1 = hashSigned(seed + oct * 997u + (i0 + 1u) * 131u);
    acc += mix(n0, n1, blend) * amp;
    amp *= 0.52;
    freq *= 2.05;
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
// Kernel 1: Build 2048 branching plasma bolt segments (bindings: 0, 1, 2, 3, 4, 5, 6)
// ---------------------------------------------------------------------------
@compute @workgroup_size(64)
fn buildArcs(@builtin(global_invocation_id) id: vec3u) {
  let segIdx = id.x;
  let totalSegs = u32(cfg.boltCfg.w + 0.5);
  if (segIdx >= totalSegs) {
    return;
  }

  let arcId = segIdx / 256u;
  let localIdx = segIdx % 256u;
  let simTime = cfg.simCfg.y;
  let intensityScale = clamp(cfg.simCfg.z, 0.2, 2.5);
  let rate = clamp(cfg.simCfg.w, 0.2, 3.0);
  let branchSetting = clamp(cfg.boltCfg.x, 1.0, 5.0);
  let strokeCount = u32(cfg.boltCfg.z + 0.5);

  // Staggered strike cadence per arc so bolts flash, restrike, and crackle organically.
  let arcRate = rate * (1.55 + 0.23 * f32(arcId));
  let phase = simTime * arcRate + f32(arcId) * 0.371;
  let strikeTick = u32(floor(phase));
  let life = fract(phase);

  // Crisp fast strike envelope with natural high-voltage flicker.
  let hasStroke = strokeCount > 0u;
  let duty = select(0.58, 0.84, hasStroke && arcId < min(strokeCount + 2u, 8u));
  if (life > duty) {
    boltsRW[segIdx] = BoltSeg(vec2f(0.0), vec2f(0.0), 0.0, 0.0, 0.0, 0.0);
    return;
  }

  let normLife = life / duty;
  let envFlash = smoothstep(0.0, 0.08, normLife) * pow(1.0 - normLife, 0.65);
  let flicker = 0.72 + 0.28 * sin(simTime * 85.0 + f32(arcId) * 4.1 + f32(strikeTick) * 2.7);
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

  // Re-jitter micro-geometry at ~18 Hz during a strike for authentic electric crackle.
  let crackleStep = u32(floor(simTime * (14.0 + 4.0 * rate)));
  let trunkSeed = arcId * 12289u + strikeTick * 6151u + (crackleStep % 3u) * 389u + 71u;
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

  impulse *= intensityScale;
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
  let halfCorona = max(seg.width * 5.8, 0.0075);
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
  let shimmer = 0.88 + 0.12 * sin(cfg.simCfg.y * 62.0 + v.localCoord.x * 4.5 + hue * 19.0);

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

  const [buildPipeline, impulsePipeline, drawPipeline] = await Promise.all([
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
    })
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

  const uniformData = new Float32Array(52); // 208 bytes

  let enabled = false;
  let lastSolid = null;
  let lastStrokesBuf = null;

  // Bind group caches.
  let buildGroups = new WeakMap(); // velRes -> WeakMap(dyeRes -> GPUBindGroup)
  let impulseGroup = null;
  let drawGroup = null;

  function clearBindGroups() {
    buildGroups = new WeakMap();
    impulseGroup = null;
    drawGroup = null;
  }

  function ensureResources() {
    if (paramsBuffer) return;

    paramsBuffer = device.createBuffer({
      label: "lightningParams",
      size: 208,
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
      return;
    }

    enabled = true;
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
      phaseShift, opacity, reset ? 1.0 : 0.0, 0.0
    ], 0);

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
