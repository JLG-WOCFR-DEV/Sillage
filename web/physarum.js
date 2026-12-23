export const maxPhysarumAgents = 524288;

const ECO_CAPACITY = 131072;
const STD_CAPACITY = 262144;
const FORCE_W = 320;
const FORCE_H = 200;

// Default bioluminescent amber-teal-ivory palette (8 x RGBA) used if caller omits colors.
const defaultColors = new Float32Array([
  0.04, 0.08, 0.16, 1,
  0.05, 0.24, 0.34, 1,
  0.10, 0.52, 0.54, 1,
  0.34, 0.78, 0.58, 1,
  0.76, 0.88, 0.44, 1,
  0.98, 0.72, 0.28, 1,
  1.00, 0.52, 0.20, 1,
  1.00, 0.94, 0.78, 1
]);

const shaderCode = `
struct PhysarumParams {
  simCfg: vec4f,    // dt, simTime, agentCount, initFrom
  sensorCfg: vec4f, // sensorAngleRad, sensorDistPx, moveSpeed, turnSpeed
  trailCfg: vec4f,  // decayRate, diffuseWeight, depositScale, trailAdvect
  coupleCfg: vec4f, // fluidToAgent, agentToFluid, maxForceOut, brushRadius
  gridCfg: vec4f,   // trailW, trailH, forceW, forceH
  boundsCfg: vec4f, // tunnel (0/1), solidEnabled (0/1), inflow, resetFlag (0/1)
  viewCfg: vec4f,   // canvasW, canvasH, aspect, strokeCount
  lookCfg: vec4f,   // phaseShift, opacity, saturation, exposure
  colors: array<vec4f, 8>,
}

struct SlimeAgent {
  pos: vec2f,
  heading: f32,
  energy: f32,
}

// Matches web/strokes.js & web/fluid.wgsl 64-byte Stroke layout.
struct Stroke {
  seg: vec4f,
  force: vec4f,
  style: vec4f,
  tint: vec4f,
}

@group(0) @binding(0) var<uniform> cfg: PhysarumParams;
@group(0) @binding(1) var velocityTex: texture_2d<f32>;
@group(0) @binding(2) var trailSrcTex: texture_2d<f32>;
@group(0) @binding(3) var solidTex: texture_2d<f32>;
@group(0) @binding(4) var linearSampler: sampler;
@group(0) @binding(5) var<storage, read> strokesBuf: array<Stroke>;
@group(0) @binding(6) var<storage, read_write> agentsBuf: array<SlimeAgent>;
@group(0) @binding(7) var<storage, read_write> depositAtomic: array<atomic<u32>>;
@group(0) @binding(8) var<storage, read_write> forceAtomic: array<atomic<i32>>;
@group(0) @binding(9) var trailDstTex: texture_storage_2d<rgba16float, write>;
@group(0) @binding(10) var forceDstTex: texture_storage_2d<rgba16float, write>;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;
const ASPECT: vec2f = vec2f(1.6, 1.0);
const DEPOSIT_FP: f32 = 1024.0;
const FORCE_FP: f32 = 10000.0;
const MAX_AGENT_IMPULSE: f32 = 0.25;

fn hash(i: u32) -> f32 {
  var x = i;
  x = (x ^ (x >> 16u)) * 0x7feb352du;
  x = (x ^ (x >> 15u)) * 0x846ca68bu;
  return f32(x ^ (x >> 16u)) / 4294967296.0;
}

fn wrapAngle(angle: f32) -> f32 {
  return angle - TAU * floor(angle / TAU);
}

fn angleDelta(goalAng: f32, curAng: f32) -> f32 {
  var d = goalAng - curAng;
  d = d - TAU * floor((d + PI) / TAU);
  return d;
}

fn sampleSolid(p: vec2f) -> vec4f {
  return textureSampleLevel(solidTex, linearSampler, clamp(p, vec2f(0.0), vec2f(1.0)), 0.0);
}

fn sampleTrail(p: vec2f) -> vec4f {
  return textureSampleLevel(trailSrcTex, linearSampler, clamp(p, vec2f(0.0), vec2f(1.0)), 0.0);
}

// Exact Sillage MAC staggered velocity sampling, returned in normalized UV units/sec.
fn faceVelocity(p: vec2f) -> vec2f {
  if (cfg.boundsCfg.x > 0.5 && p.x <= 0.0) {
    return vec2f(cfg.boundsCfg.z / 320.0, 0.0);
  }
  if (cfg.boundsCfg.y > 0.5 && sampleSolid(p).g <= 0.0) {
    return vec2f(0.0);
  }
  let halfCell = 0.5 / vec2f(textureDimensions(velocityTex));
  let q = clamp(p, vec2f(0.0), vec2f(1.0));
  return vec2f(
    textureSampleLevel(velocityTex, linearSampler, q - vec2f(halfCell.x, 0.0), 0.0).x,
    textureSampleLevel(velocityTex, linearSampler, q - vec2f(0.0, halfCell.y), 0.0).y
  ) / vec2f(320.0, 200.0);
}

fn wrapOrClampPos(p: vec2f, tunnel: bool) -> vec2f {
  if (tunnel) {
    return vec2f(fract(p.x + 1.0), clamp(p.y, 0.002, 0.998));
  }
  return clamp(p, vec2f(0.002), vec2f(0.998));
}

fn seedAgent(idx: u32, seed: u32, tunnel: bool, hasSolid: bool) -> SlimeAgent {
  let margin = 0.006;
  var pos = vec2f(0.5, 0.5);
  var heading = 0.0;
  var energy = 0.75 + 0.50 * hash(seed + 43u);

  for (var attempt = 0u; attempt < 14u; attempt++) {
    let s = seed + attempt * 1597u;
    let pick = hash(s * 3u + 1u);
    var cand = vec2f(0.5, 0.5);
    var ang = hash(s * 3u + 2u) * TAU;

    if (attempt < 6u && !tunnel && pick < 0.65) {
      // Organic floral ring / disk around centre so transport veins self-organize immediately.
      let theta = hash(s * 5u + 7u) * TAU;
      let radialU = hash(s * 5u + 11u);
      let lobe = 1.0 + 0.085 * sin(5.0 * theta);
      let rad = (0.11 + 0.27 * sqrt(radialU)) * lobe;
      let offsetPhys = vec2f(cos(theta), sin(theta)) * rad;
      cand = vec2f(0.5, 0.5) + offsetPhys / ASPECT;
      // Slight inward + tangential bias creates crisp branching webs.
      let swirlSign = select(-1.0, 1.0, hash(s * 5u + 13u) > 0.5);
      ang = theta + PI + swirlSign * (0.35 + 0.45 * hash(s * 5u + 17u));
    } else if (attempt < 6u && !tunnel && pick < 0.85) {
      // Three satellite nutrient nodes so long arterial bridges span the domain.
      let clusterId = u32(hash(s * 7u + 19u) * 3.0) % 3u;
      let cTheta = f32(clusterId) * (TAU / 3.0) + 0.45;
      let cCenter = vec2f(0.5, 0.5) + vec2f(cos(cTheta), sin(cTheta)) * 0.34 / ASPECT;
      let subTheta = hash(s * 7u + 23u) * TAU;
      let subRad = 0.075 * sqrt(hash(s * 7u + 29u));
      cand = cCenter + vec2f(cos(subTheta), sin(subTheta)) * subRad / ASPECT;
      ang = subTheta + PI + (hash(s * 7u + 31u) - 0.5) * 1.1;
    } else {
      // Full-domain organic web scatter (also primary distribution in wind tunnel mode).
      cand = vec2f(
        0.02 + 0.96 * hash(s * 11u + 37u),
        0.03 + 0.94 * hash(s * 11u + 41u)
      );
      if (tunnel) {
        ang = (hash(s * 11u + 47u) - 0.5) * 1.4;
      }
    }

    cand = clamp(cand, vec2f(0.008), vec2f(0.992));
    if (!hasSolid || sampleSolid(cand).g > margin) {
      pos = cand;
      heading = wrapAngle(ang);
      break;
    }
    if (attempt == 13u) {
      pos = vec2f(0.03 + 0.94 * hash(seed + 991u), 0.04 + 0.92 * hash(seed + 997u));
      heading = wrapAngle(ang);
    }
  }

  return SlimeAgent(pos, heading, energy);
}

@compute @workgroup_size(256)
fn clearAtomics(@builtin(global_invocation_id) id: vec3u) {
  let idx = id.x;
  let depTotal = u32(cfg.gridCfg.x) * u32(cfg.gridCfg.y);
  let forceTotal = u32(cfg.gridCfg.z) * u32(cfg.gridCfg.w) * 2u;
  if (idx < depTotal) {
    atomicStore(&depositAtomic[idx], 0u);
  }
  if (idx < forceTotal) {
    atomicStore(&forceAtomic[idx], 0i);
  }
}

@compute @workgroup_size(128)
fn stepAgents(@builtin(global_invocation_id) id: vec3u) {
  let idx = id.x;
  let totalAgents = u32(cfg.simCfg.z);
  if (idx >= totalAgents) {
    return;
  }

  let dt = cfg.simCfg.x;
  let simTime = cfg.simCfg.y;
  let initFrom = u32(cfg.simCfg.w);
  let tunnel = cfg.boundsCfg.x > 0.5;
  let hasSolid = cfg.boundsCfg.y > 0.5;
  let doReset = cfg.boundsCfg.w > 0.5;
  let trailDims = vec2f(cfg.gridCfg.x, cfg.gridCfg.y);
  let trailW = u32(cfg.gridCfg.x);
  let trailH = u32(cfg.gridCfg.y);
  let forceW = u32(cfg.gridCfg.z);
  let forceH = u32(cfg.gridCfg.w);
  let margin = 0.004;

  var ag = agentsBuf[idx];
  let stepSeed = idx * 733u + u32(simTime * 1009.0) * 7477u + 29u;
  let needsInit = doReset || idx >= initFrom || ag.energy <= 0.0;

  if (needsInit) {
    ag = seedAgent(idx, idx * 911u + u32(simTime * 131.0) * 3571u + 17u, tunnel, hasSolid);
    agentsBuf[idx] = ag;
    let tx0 = min(u32(clamp(ag.pos.x, 0.0, 0.9999) * trailDims.x), trailW - 1u);
    let ty0 = min(u32(clamp(ag.pos.y, 0.0, 0.9999) * trailDims.y), trailH - 1u);
    let initDep = u32(clamp(round(cfg.trailCfg.z * 0.65 * DEPOSIT_FP), 1.0, 32768.0));
    atomicAdd(&depositAtomic[ty0 * trailW + tx0], initDep);
    return;
  }

  if (dt <= 0.0) {
    if (hasSolid) {
      let sHold = sampleSolid(ag.pos);
      if (sHold.g <= margin) {
        let nRaw = sHold.ba;
        let nLen = length(nRaw);
        if (nLen > 1e-4) {
          ag.pos = clamp(
            ag.pos + (nRaw / nLen) * (margin - sHold.g + 0.0025) / ASPECT,
            vec2f(0.002),
            vec2f(0.998)
          );
          agentsBuf[idx] = ag;
        }
      }
    }
    return;
  }

  // 1. Three pheromone sensors (left, center, right) in isotropic physical space.
  let sensorAngle = cfg.sensorCfg.x;
  let sensorDistUv = max(cfg.sensorCfg.y / vec2f(640.0, 400.0), vec2f(1.25) / trailDims);
  let moveSpeed = cfg.sensorCfg.z;
  let turnSpeed = cfg.sensorCfg.w;

  let angC = ag.heading;
  let angL = ag.heading - sensorAngle;
  let angR = ag.heading + sensorAngle;

  let posC = wrapOrClampPos(ag.pos + vec2f(cos(angC), sin(angC)) * sensorDistUv, tunnel);
  let posL = wrapOrClampPos(ag.pos + vec2f(cos(angL), sin(angL)) * sensorDistUv, tunnel);
  let posR = wrapOrClampPos(ag.pos + vec2f(cos(angR), sin(angR)) * sensorDistUv, tunnel);

  var wC = sampleTrail(posC).r;
  var wL = sampleTrail(posL).r;
  var wR = sampleTrail(posR).r;

  if (hasSolid) {
    if (sampleSolid(posC).g <= margin * 1.4) { wC = -1.0; }
    if (sampleSolid(posL).g <= margin * 1.4) { wL = -1.0; }
    if (sampleSolid(posR).g <= margin * 1.4) { wR = -1.0; }
  }

  // 2. Stochastic Jones-2010 steering + gentle organic wander.
  let r1 = hash(stepSeed + 17u);
  let r2 = hash(stepSeed + 53u);
  let r3 = hash(stepSeed + 89u);
  let turnStep = min(turnSpeed * dt, sensorAngle * 1.35);

  if (wC > wL && wC > wR) {
    ag.heading += (r1 - 0.5) * 0.14 * turnStep;
  } else if (wC < wL && wC < wR) {
    let dirSign = select(-1.0, 1.0, r1 > 0.5);
    ag.heading += dirSign * turnStep * (0.68 + 0.64 * r2);
  } else if (wL > wR) {
    ag.heading -= turnStep * (0.72 + 0.56 * r2);
  } else if (wR > wL) {
    ag.heading += turnStep * (0.72 + 0.56 * r2);
  } else {
    ag.heading += (r3 - 0.5) * 0.55 * turnStep;
  }

  // 3. Interactive strokes coupling (brush, vortex, blackhole, jet, source, eraser).
  let nStrokes = min(u32(cfg.viewCfg.w), 64u);
  let baseBrushR = max(cfg.coupleCfg.w, 0.014);
  var strokePushPhys = vec2f(0.0);
  var strokeSteerVec = vec2f(0.0);
  var strokeSteerWeight = 0.0;
  var energyDelta = 0.0;

  for (var k = 0u; k < nStrokes; k++) {
    let st = strokesBuf[k];
    let kind = u32(st.style.x + 0.5);
    let rEff = max(baseBrushR * max(st.force.w, 0.4), 0.018);

    // Closest point on swept segment in aspect-corrected space.
    let segA = st.seg.xy * ASPECT;
    let segB = st.seg.zw * ASPECT;
    let segAB = segB - segA;
    let segLen2 = dot(segAB, segAB);
    let pPhys = ag.pos * ASPECT;
    let projT = select(0.0, clamp(dot(pPhys - segA, segAB) / max(segLen2, 1e-6), 0.0, 1.0), segLen2 > 1e-6);
    let nearest = segA + segAB * projT;
    let rel = pPhys - nearest;
    let dist2 = dot(rel, rel);
    let invR2 = 1.0 / max(rEff * rEff, 1e-5);

    if (kind == 0u) {
      // Brush / comb: draws slime mold toward the stroke with gentle wake swirl.
      let falloff = exp(-dist2 * invR2 * 0.55);
      if (falloff > 0.01) {
        let dist = max(sqrt(dist2), 1e-4);
        let toStroke = -rel / dist;
        let tangent = vec2f(-rel.y, rel.x) / dist * st.force.z;
        let impulseDir = st.force.xy / 200.0;
        let influence = falloff * (0.45 + 0.55 * st.style.y);
        strokeSteerVec += (toStroke * 0.72 + tangent * 0.32 + clamp(impulseDir, vec2f(-1.0), vec2f(1.0)) * 0.65) * influence;
        strokeSteerWeight += influence * 1.6;
        strokePushPhys += (clamp(impulseDir, vec2f(-0.6), vec2f(0.6)) * 0.45 + toStroke * 0.04) * influence;
        energyDelta += 0.55 * influence * dt;
      }
    } else if (kind == 1u || kind == 2u) {
      // Vortex (1) & Black hole (2): swirl tangentially + gentle orbital/radial pull.
      let falloff = exp(-dist2 * invR2 * 0.45);
      if (falloff > 0.01) {
        let dist = max(sqrt(dist2), 1e-4);
        let tangent = vec2f(-rel.y, rel.x) / dist * st.force.z;
        let inward = -rel / dist;
        let strength = st.style.w * falloff;
        let pullBias = select(0.28, 0.85, kind == 2u);
        let swirlBias = select(0.95, 0.65, kind == 2u);
        strokeSteerVec += (tangent * swirlBias + inward * pullBias) * strength;
        strokeSteerWeight += strength * 1.4;
        strokePushPhys += (tangent * 0.14 * swirlBias + inward * 0.10 * pullBias) * strength;
      }
    } else if (kind == 3u) {
      // Jet: pushes and aligns agents along jet axis.
      let falloff = exp(-dist2 * invR2 * 0.50);
      if (falloff > 0.01) {
        let axis = st.force.xy;
        let aLen = length(axis);
        let dirAxis = select(vec2f(1.0, 0.0), axis / aLen, aLen > 1e-4);
        let strength = st.style.w * falloff;
        strokeSteerVec += dirAxis * strength;
        strokeSteerWeight += strength * 1.5;
        strokePushPhys += dirAxis * (0.20 * strength);
      }
    } else if (kind == 4u) {
      // Persistent source: acts as a nutrient attractor feeding the slime network.
      let falloff = exp(-dist2 * invR2 * 0.35);
      if (falloff > 0.01) {
        let dist = max(sqrt(dist2), 1e-4);
        let inward = -rel / dist;
        let strength = st.style.w * falloff;
        strokeSteerVec += inward * strength;
        strokeSteerWeight += strength * 1.3;
        energyDelta += 0.65 * strength * dt;
      }
    } else if (kind == 5u) {
      // Eraser: gently repels agents and drains local energy.
      let falloff = exp(-dist2 * invR2 * 0.75);
      if (falloff > 0.01) {
        let dist = max(sqrt(dist2), 1e-4);
        let outward = rel / dist;
        let strength = st.style.w * falloff;
        strokeSteerVec += outward * strength;
        strokeSteerWeight += strength * 1.8;
        strokePushPhys += outward * (0.18 * strength);
        energyDelta -= 1.2 * strength * dt;
      }
    }
  }

  if (strokeSteerWeight > 1e-4 && length(strokeSteerVec) > 1e-4) {
    let desiredAng = atan2(strokeSteerVec.y, strokeSteerVec.x);
    let blendAng = clamp(strokeSteerWeight * dt * 4.5, 0.0, 0.65);
    ag.heading += angleDelta(desiredAng, ag.heading) * blendAng;
  }

  // 4. Fluid -> Agent advection + self-propulsion.
  let fluidPull = cfg.coupleCfg.x;
  let vFluidUv = faceVelocity(ag.pos);
  let vFluidPhys = vFluidUv * ASPECT;
  let fluidSpd = length(vFluidPhys);

  // Mild streamline alignment in strong currents while preserving organic branching.
  if (fluidPull > 0.01 && fluidSpd > 0.015) {
    let flowAng = atan2(vFluidPhys.y, vFluidPhys.x);
    let alignAlpha = clamp(fluidSpd * fluidPull * 1.35 * dt, 0.0, 0.35);
    ag.heading += angleDelta(flowAng, ag.heading) * alignAlpha;
  }

  let selfSpd = moveSpeed * (0.80 + 0.35 * ag.energy);
  let vSelfPhys = vec2f(cos(ag.heading), sin(ag.heading)) * selfSpd;
  let vTotalUv = (vSelfPhys + strokePushPhys) / ASPECT + vFluidUv * fluidPull;
  var nextPos = ag.pos + vTotalUv * dt;

  // 5. Domain boundaries (wrap X in wind tunnel; soft bounce in closed box).
  if (tunnel) {
    if (nextPos.x >= 1.0) {
      nextPos.x = fract(nextPos.x);
    } else if (nextPos.x < 0.0) {
      nextPos.x = fract(nextPos.x + 1.0);
    }
    if (nextPos.y < 0.003) {
      nextPos.y = 0.003;
      ag.heading = -ag.heading + (r2 - 0.5) * 0.25;
    } else if (nextPos.y > 0.997) {
      nextPos.y = 0.997;
      ag.heading = -ag.heading + (r2 - 0.5) * 0.25;
    }
  } else {
    if (nextPos.x < 0.003) {
      nextPos.x = 0.003;
      ag.heading = PI - ag.heading + (r2 - 0.5) * 0.30;
    } else if (nextPos.x > 0.997) {
      nextPos.x = 0.997;
      ag.heading = PI - ag.heading + (r2 - 0.5) * 0.30;
    }
    if (nextPos.y < 0.003) {
      nextPos.y = 0.003;
      ag.heading = -ag.heading + (r3 - 0.5) * 0.30;
    } else if (nextPos.y > 0.997) {
      nextPos.y = 0.997;
      ag.heading = -ag.heading + (r3 - 0.5) * 0.30;
    }
  }

  // 6. Solid SDF collision & reflection along s.ba normal.
  if (hasSolid) {
    let s = sampleSolid(nextPos);
    if (s.g <= margin) {
      let nRaw = s.ba;
      let nLen = length(nRaw);
      var pushed = nextPos;
      if (nLen > 1e-4) {
        let nDir = nRaw / nLen;
        pushed = clamp(
          nextPos + nDir * (margin - s.g + 0.0025) / ASPECT,
          vec2f(0.002),
          vec2f(0.998)
        );
        let dirVec = vec2f(cos(ag.heading), sin(ag.heading));
        let dn = dot(dirVec, nDir);
        if (dn < 0.0) {
          let refVec = dirVec - 2.0 * dn * nDir;
          ag.heading = atan2(refVec.y, refVec.x) + (hash(stepSeed + 311u) - 0.5) * 0.35;
        }
      }
      if (sampleSolid(pushed).g > margin * 0.35) {
        nextPos = pushed;
      } else {
        ag = seedAgent(idx, stepSeed + 2311u, tunnel, hasSolid);
        nextPos = ag.pos;
      }
    }
  }

  ag.heading = wrapAngle(ag.heading);
  ag.pos = nextPos;
  let foodSense = clamp(max(wC, 0.0), 0.0, 2.0);
  let goalEnergy = 0.55 + 0.45 * min(foodSense, 1.4);
  ag.energy = clamp(mix(ag.energy, goalEnergy, clamp(dt * 1.4, 0.0, 1.0)) + energyDelta, 0.25, 1.65);
  agentsBuf[idx] = ag;

  // 7. Atomic pheromone deposit into depositAtomic (u32 fixed-point, overflow-safe).
  let tx = min(u32(clamp(ag.pos.x, 0.0, 0.9999) * trailDims.x), trailW - 1u);
  let ty = min(u32(clamp(ag.pos.y, 0.0, 0.9999) * trailDims.y), trailH - 1u);
  let depAmt = cfg.trailCfg.z * (0.65 + 0.45 * ag.energy);
  let depFixed = u32(clamp(round(depAmt * DEPOSIT_FP), 1.0, 32768.0));
  atomicAdd(&depositAtomic[ty * trailW + tx], depFixed);

  // 8. Atomic Agent -> Fluid momentum push into forceAtomic (i32 fixed-point, S = 10000).
  let agentToFluid = cfg.coupleCfg.y;
  if (agentToFluid > 0.0001) {
    // Active swimming propulsion with mild viscous drag relaxation keeps feedback energy-bounded.
    let propDir = vec2f(cos(ag.heading), sin(ag.heading)) * selfSpd;
    let relPush = (propDir - vFluidPhys * 0.35) * agentToFluid * (0.7 + 0.3 * ag.energy);
    // Strict per-agent clamp (<= 0.25 * 10000 = 2500): 524288 * 2500 < i32::MAX -> zero overflow!
    let clampedPush = clamp(relPush, vec2f(-MAX_AGENT_IMPULSE), vec2f(MAX_AGENT_IMPULSE));
    let fx = min(u32(clamp(ag.pos.x, 0.0, 0.9999) * f32(forceW)), forceW - 1u);
    let fy = min(u32(clamp(ag.pos.y, 0.0, 0.9999) * f32(forceH)), forceH - 1u);
    let fBase = (fy * forceW + fx) * 2u;
    atomicAdd(&forceAtomic[fBase], i32(round(clampedPush.x * FORCE_FP)));
    atomicAdd(&forceAtomic[fBase + 1u], i32(round(clampedPush.y * FORCE_FP)));
  }
}

@compute @workgroup_size(8, 8)
fn diffuseDecayTrail(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(trailDstTex);
  if (any(id.xy >= dims)) {
    return;
  }

  let fDims = vec2f(dims);
  let h = 1.0 / fDims;
  let uv = (vec2f(id.xy) + 0.5) * h;
  let dt = cfg.simCfg.x;
  let tunnel = cfg.boundsCfg.x > 0.5;
  let hasSolid = cfg.boundsCfg.y > 0.5;
  let doReset = cfg.boundsCfg.w > 0.5;

  let cellIdx = id.y * dims.x + id.x;
  let depRaw = f32(atomicLoad(&depositAtomic[cellIdx])) / DEPOSIT_FP;

  // Normalize deposit by agent count, grid area, and frame dt so exposure is FPS- and tier-independent.
  let countNorm = 262144.0 / max(cfg.simCfg.z, 1024.0);
  let areaNorm = (fDims.x * fDims.y) / (640.0 * 400.0);
  let dtScale = select(clamp(dt * 60.0, 0.0, 2.5), 1.0, doReset);
  let dep = depRaw * countNorm * areaNorm * dtScale;

  if (hasSolid && sampleSolid(uv).g <= 0.0) {
    textureStore(trailDstTex, id.xy, vec4f(0.0));
    return;
  }

  // Mild fluid advection of the chemical trail map.
  let vUv = faceVelocity(uv);
  let advUv = wrapOrClampPos(uv - vUv * cfg.trailCfg.w * dt, tunnel);
  let center = sampleTrail(advUv);

  // 3x3 isotropic Gaussian blur with Neumann zero-flux against solid obstacles.
  var blurred = center * 0.25;
  let offsets = array<vec2f, 8>(
    vec2f(-1.0,  0.0), vec2f( 1.0,  0.0), vec2f( 0.0, -1.0), vec2f( 0.0,  1.0),
    vec2f(-1.0, -1.0), vec2f( 1.0, -1.0), vec2f(-1.0,  1.0), vec2f( 1.0,  1.0)
  );
  let weights = array<f32, 8>(
    0.125, 0.125, 0.125, 0.125,
    0.0625, 0.0625, 0.0625, 0.0625
  );

  for (var n = 0u; n < 8u; n++) {
    let q = wrapOrClampPos(advUv + offsets[n] * h, tunnel);
    var sVal = sampleTrail(q);
    if (hasSolid && sampleSolid(q).g <= 0.0) {
      sVal = center;
    }
    blurred += sVal * weights[n];
  }

  let diffAlpha = clamp(cfg.trailCfg.y * min(dt * 60.0, 2.0), 0.0, 0.88);
  let diffused = mix(center, blurred, diffAlpha);

  let decayRate = cfg.trailCfg.x;
  let evapFast = exp(-decayRate * dt);
  let evapSlow = exp(-decayRate * 0.42 * dt);

  var nextR = diffused.r * evapFast + dep;
  var nextG = mix(diffused.g * evapSlow, nextR, clamp(dt * 3.0, 0.0, 0.5));
  var nextB = diffused.b * exp(-7.5 * dt) + min(dep * 2.2, 3.0);
  let speedHint = min(length(vUv * ASPECT) * 1.8, 2.0);
  var nextA = mix(diffused.a * evapSlow, speedHint, clamp(dt * 4.0, 0.0, 1.0));

  if (doReset) {
    nextR = dep;
    nextG = dep * 0.4;
    nextB = min(dep * 1.5, 2.0);
    nextA = 0.0;
  }

  textureStore(
    trailDstTex,
    id.xy,
    clamp(vec4f(nextR, nextG, nextB, nextA), vec4f(0.0), vec4f(16.0))
  );
}

@compute @workgroup_size(8, 8)
fn resolveForce(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(forceDstTex);
  if (any(id.xy >= dims)) {
    return;
  }

  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let hasSolid = cfg.boundsCfg.y > 0.5;
  if (hasSolid && sampleSolid(uv).g <= 0.0) {
    textureStore(forceDstTex, id.xy, vec4f(0.0));
    return;
  }

  // Smooth 3x3 Gaussian average over forceAtomic for clean divergence-free Navier-Stokes forcing.
  let ix = i32(id.x);
  let iy = i32(id.y);
  let maxX = i32(dims.x) - 1;
  let maxY = i32(dims.y) - 1;
  var accumForce = vec2f(0.0);
  for (var dy = -1; dy <= 1; dy++) {
    let sy = u32(clamp(iy + dy, 0, maxY));
    let wy = select(0.25, 0.5, dy == 0);
    for (var dx = -1; dx <= 1; dx++) {
      let sx = u32(clamp(ix + dx, 0, maxX));
      let wx = select(0.25, 0.5, dx == 0);
      let fBase = (sy * dims.x + sx) * 2u;
      let fx = f32(atomicLoad(&forceAtomic[fBase])) / FORCE_FP;
      let fy = f32(atomicLoad(&forceAtomic[fBase + 1u])) / FORCE_FP;
      accumForce += vec2f(fx, fy) * (wx * wy);
    }
  }

  // Normalize by agent count so 131k / 262k / 524k exert comparable fluid momentum.
  let countNorm = 262144.0 / max(cfg.simCfg.z, 1024.0);
  let accel = accumForce * (42.0 * countNorm);

  // Soft radial tanh saturation guarantees 100% energy-bounded bidirectional coupling.
  let maxForce = max(cfg.coupleCfg.z, 1.0);
  let mag = length(accel);
  var bounded = vec2f(0.0);
  if (mag > 1e-5 && cfg.simCfg.x > 0.0) {
    bounded = (accel / mag) * (maxForce * tanh(mag / maxForce));
  }

  textureStore(forceDstTex, id.xy, vec4f(bounded.x, bounded.y, min(mag / maxForce, 1.0), 1.0));
}

struct FullscreenVert {
  @builtin(position) clipPos: vec4f,
  @location(0) screenUv: vec2f,
}

@vertex
fn drawVert(@builtin(vertex_index) vIdx: u32) -> FullscreenVert {
  let p = vec2f(f32((vIdx << 1u) & 2u), f32(vIdx & 2u));
  return FullscreenVert(vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), p);
}

fn viewUv(screen: vec2f) -> vec2f {
  let aspect = cfg.viewCfg.z;
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
  let yShift = select(0.0, (1.0 - scale.y) * 0.5, cfg.boundsCfg.x > 0.5);
  return (screen - 0.5) * scale + 0.5 + vec2f(0.0, yShift);
}

fn paletteColor(phase: f32) -> vec3f {
  let u = fract(phase) * 8.0;
  let idx = u32(u);
  return mix(cfg.colors[idx].rgb, cfg.colors[(idx + 1u) % 8u].rgb, smoothstep(0.0, 1.0, fract(u)));
}

fn settle(x: f32) -> f32 {
  let t = max(x, 0.0);
  return 2.0 * t / (t + 9.0);
}

@fragment
fn drawFrag(v: FullscreenVert) -> @location(0) vec4f {
  let uv = viewUv(v.screenUv);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4f(0.0);
  }

  let trail = sampleTrail(uv);
  let solidSample = sampleSolid(uv);
  let solidMask = select(1.0, smoothstep(-0.001, 0.004, solidSample.g), cfg.boundsCfg.y > 0.5);

  // Main veins carry many times the trail of a thread: compress, or they all burn to the same flat white.
  let density = settle(trail.r);
  let backbone = settle(trail.g);
  let activity = max(trail.b, 0.0);

  // Subtle 2.5D filament micro-relief from pheromone gradient.
  let h = 1.0 / vec2f(cfg.gridCfg.x, cfg.gridCfg.y);
  let gx = settle(sampleTrail(uv + vec2f(h.x, 0.0)).r) - settle(sampleTrail(uv - vec2f(h.x, 0.0)).r);
  let gy = settle(sampleTrail(uv + vec2f(0.0, h.y)).r) - settle(sampleTrail(uv - vec2f(0.0, h.y)).r);
  let normal = normalize(vec3f(-gx * 2.4, -gy * 2.4, 1.0));
  let lightDir = normalize(vec3f(-0.42, -0.58, 0.70));
  let sheen = pow(max(0.0, dot(normal, lightDir)), 8.0);

  // Nonlinear HDR contrast curve for razor-sharp veins + glowing dense network nodes.
  let vein = 1.0 - exp(-1.35 * pow(density, 1.18));
  let halo = 1.0 - exp(-0.85 * backbone);
  let nodeCore = smoothstep(0.50, 2.35, density + 0.40 * activity);
  let tipSpark = smoothstep(0.25, 1.65, activity) * vein;

  let phase = cfg.lookCfg.x + 0.14 + 0.40 * vein + 0.22 * halo + 0.10 * trail.a;
  let baseTint = paletteColor(phase);
  let tipTint = paletteColor(phase + 0.18);
  let warmGlow = mix(tipTint, vec3f(1.48, 1.18, 0.76), 0.52);

  var col = baseTint * (0.26 * halo + 1.12 * vein)
          + warmGlow * (0.50 * nodeCore + 0.22 * tipSpark)
          + mix(baseTint, vec3f(1.0, 0.96, 0.88), 0.55) * (0.18 * sheen * vein);

  // Apply saturation & exposure while preserving HDR headroom for Bloom + AgX.
  let luma = dot(col, vec3f(0.24, 0.57, 0.19));
  col = max(mix(vec3f(luma), col, cfg.lookCfg.z) * cfg.lookCfg.w, vec3f(0.0));

  let noiseGate = smoothstep(0.006, 0.040, density + 0.50 * backbone);
  let alpha = clamp((0.90 * vein + 0.28 * halo + 0.22 * nodeCore) * noiseGate * cfg.lookCfg.y * solidMask, 0.0, 1.0);
  return vec4f(col, alpha);
}
`;

function pickCapacity(requested) {
  if (requested <= ECO_CAPACITY) return ECO_CAPACITY;
  if (requested <= STD_CAPACITY) return STD_CAPACITY;
  return maxPhysarumAgents;
}

export async function makePhysarum(device, format) {
  const shader = device.createShaderModule({ label: "Physarum slime mold", code: shaderCode });
  const diag = await shader.getCompilationInfo();
  const errs = diag.messages.filter(m => m.type === "error");
  if (errs.length) {
    throw Error("physarum.wgsl: " + errs.map(e => `${e.lineNum} ${e.message}`).join("\n"));
  }

  const blend = {
    color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }
  };

  const [clearPipeline, stepPipeline, diffusePipeline, resolvePipeline, renderPipeline] = await Promise.all([
    device.createComputePipelineAsync({
      label: "clearPhysarumAtomics",
      layout: "auto",
      compute: { module: shader, entryPoint: "clearAtomics" }
    }),
    device.createComputePipelineAsync({
      label: "stepPhysarumAgents",
      layout: "auto",
      compute: { module: shader, entryPoint: "stepAgents" }
    }),
    device.createComputePipelineAsync({
      label: "diffuseDecayPhysarumTrail",
      layout: "auto",
      compute: { module: shader, entryPoint: "diffuseDecayTrail" }
    }),
    device.createComputePipelineAsync({
      label: "resolvePhysarumForce",
      layout: "auto",
      compute: { module: shader, entryPoint: "resolveForce" }
    }),
    device.createRenderPipelineAsync({
      label: "drawPhysarum",
      layout: "auto",
      vertex: { module: shader, entryPoint: "drawVert" },
      fragment: { module: shader, entryPoint: "drawFrag", targets: [{ format, blend }] }
    })
  ]);

  const paramsBuffer = device.createBuffer({
    label: "physarumParams",
    size: 256,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
  });
  const sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });
  const data = new Float32Array(64);

  // All heavy GPU resources are lazily allocated on first activation (!config.physarum -> 0 VRAM).
  let enabled = false;
  let agentCount = 0;
  let capacity = 0;
  let initializedCount = 0;
  let agentsBuffer = null;

  let trailW = 0;
  let trailH = 0;
  let trailIdx = 0;
  let trailTextures = null;
  let trailViews = null;
  let depositAtomicBuffer = null;

  let forceAtomicBuffer = null;
  let forceTexture = null;
  let forceView = null;
  let fallbackStrokesBuffer = null;

  // Bind group caches.
  let clearGroup = null;
  let resolveGroup = null;
  let drawGroups = [null, null];
  let stepGroups = new WeakMap();
  let diffuseGroups = new WeakMap();
  let lastSolidView = null;
  let lastStrokesBuffer = null;

  function invalidateTrailBindings() {
    clearGroup = null;
    drawGroups = [null, null];
    stepGroups = new WeakMap();
    diffuseGroups = new WeakMap();
  }

  function ensureResources(requestedCount, isEco) {
    let reseeded = false;

    const neededCap = pickCapacity(requestedCount);
    if (!agentsBuffer || neededCap !== capacity) {
      capacity = neededCap;
      initializedCount = 0;
      reseeded = true;
      agentsBuffer = device.createBuffer({
        label: "physarumAgents",
        size: capacity * 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
      });
      stepGroups = new WeakMap();
    }

    const wantedW = isEco ? 320 : 640;
    const wantedH = isEco ? 200 : 400;
    if (!trailTextures || wantedW !== trailW || wantedH !== trailH) {
      trailW = wantedW;
      trailH = wantedH;
      trailIdx = 0;
      reseeded = true;
      trailTextures = [0, 1].map(i =>
        device.createTexture({
          label: `physarumTrail${i}`,
          size: [trailW, trailH],
          format: "rgba16float",
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST
        })
      );
      trailViews = trailTextures.map(t => t.createView());
      depositAtomicBuffer = device.createBuffer({
        label: "physarumDepositAtomic",
        size: trailW * trailH * 4,
        usage: GPUBufferUsage.STORAGE
      });
      invalidateTrailBindings();
    }

    if (!forceAtomicBuffer) {
      forceAtomicBuffer = device.createBuffer({
        label: "physarumForceAtomic",
        size: FORCE_W * FORCE_H * 2 * 4,
        usage: GPUBufferUsage.STORAGE
      });
      forceTexture = device.createTexture({
        label: "physarumForceTex",
        size: [FORCE_W, FORCE_H],
        format: "rgba16float",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST
      });
      forceView = forceTexture.createView();
      clearGroup = null;
      resolveGroup = null;
      stepGroups = new WeakMap();
    }

    return reseeded;
  }

  function getClearGroup() {
    if (!clearGroup) {
      clearGroup = device.createBindGroup({
        layout: clearPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 7, resource: { buffer: depositAtomicBuffer } },
          { binding: 8, resource: { buffer: forceAtomicBuffer } }
        ]
      });
    }
    return clearGroup;
  }

  function getResolveGroup(solidView) {
    if (!resolveGroup) {
      resolveGroup = device.createBindGroup({
        layout: resolvePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 3, resource: solidView },
          { binding: 4, resource: sampler },
          { binding: 8, resource: { buffer: forceAtomicBuffer } },
          { binding: 10, resource: forceView }
        ]
      });
    }
    return resolveGroup;
  }

  function getStepGroup(velocityView, solidView, strokesBuf, srcIdx) {
    let pair = stepGroups.get(velocityView);
    if (!pair) {
      pair = [null, null];
      stepGroups.set(velocityView, pair);
    }
    if (!pair[srcIdx]) {
      pair[srcIdx] = device.createBindGroup({
        layout: stepPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 1, resource: velocityView },
          { binding: 2, resource: trailViews[srcIdx] },
          { binding: 3, resource: solidView },
          { binding: 4, resource: sampler },
          { binding: 5, resource: { buffer: strokesBuf } },
          { binding: 6, resource: { buffer: agentsBuffer } },
          { binding: 7, resource: { buffer: depositAtomicBuffer } },
          { binding: 8, resource: { buffer: forceAtomicBuffer } }
        ]
      });
    }
    return pair[srcIdx];
  }

  function getDiffuseGroup(velocityView, solidView, srcIdx) {
    let pair = diffuseGroups.get(velocityView);
    if (!pair) {
      pair = [null, null];
      diffuseGroups.set(velocityView, pair);
    }
    const dstIdx = 1 - srcIdx;
    if (!pair[srcIdx]) {
      pair[srcIdx] = device.createBindGroup({
        layout: diffusePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 1, resource: velocityView },
          { binding: 2, resource: trailViews[srcIdx] },
          { binding: 3, resource: solidView },
          { binding: 4, resource: sampler },
          { binding: 7, resource: { buffer: depositAtomicBuffer } },
          { binding: 9, resource: trailViews[dstIdx] }
        ]
      });
    }
    return pair[srcIdx];
  }

  function getDrawGroup(solidView, idx) {
    if (!drawGroups[idx]) {
      drawGroups[idx] = device.createBindGroup({
        layout: renderPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: trailViews[idx] },
          { binding: 3, resource: solidView },
          { binding: 4, resource: sampler }
        ]
      });
    }
    return drawGroups[idx];
  }

  function update(
    pass,
    velocityView,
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
    if (!config || !config.physarum) {
      enabled = false;
      return;
    }

    const isEco = config.quality === "eco";
    const defaultCount = isEco ? ECO_CAPACITY : (config.quality === "ultra" ? maxPhysarumAgents : STD_CAPACITY);
    const requested = Math.min(
      maxPhysarumAgents,
      Math.max(1024, Math.floor(config.physarumCount ?? defaultCount))
    );

    const reallocated = ensureResources(requested, isEco);
    enabled = true;
    agentCount = requested;

    let activeStrokesBuf = strokesBuffer;
    if (!activeStrokesBuf) {
      if (!fallbackStrokesBuffer) {
        fallbackStrokesBuffer = device.createBuffer({
          label: "physarumEmptyStrokes",
          size: 64,
          usage: GPUBufferUsage.STORAGE
        });
      }
      activeStrokesBuf = fallbackStrokesBuffer;
    }

    if (solidView !== lastSolidView) {
      lastSolidView = solidView;
      resolveGroup = null;
      drawGroups = [null, null];
      stepGroups = new WeakMap();
      diffuseGroups = new WeakMap();
    }
    if (activeStrokesBuf !== lastStrokesBuffer) {
      lastStrokesBuffer = activeStrokesBuf;
      stepGroups = new WeakMap();
    }

    const doReset = !!(reset || reallocated || initializedCount === 0);
    const initFrom = doReset ? 0 : initializedCount;

    const sensorAngleRad = ((config.physarumSensorAngle ?? 32) * Math.PI) / 180;
    const sensorDistPx = Math.max(3, Math.min(30, config.physarumSensorDist ?? 11));
    const moveSpeed = Math.max(0.02, Math.min(0.45, config.physarumSpeed ?? 0.125));
    const turnSpeed = Math.max(1.0, Math.min(18.0, config.physarumTurnSpeed ?? (sensorAngleRad * 9.5)));

    const decayRate = Math.max(0.5, Math.min(12.0, config.physarumDecay ?? 3.2));
    const diffuseWeight = Math.max(0.05, Math.min(0.85, config.physarumDiffuse ?? 0.42));
    const depositScale = Math.max(0.01, Math.min(0.5, config.physarumDeposit ?? 0.068));

    const fluidToAgent = Math.max(0, Math.min(2.5, config.physarumFluidToAgent ?? 0.85));
    const agentToFluid = Math.max(0, Math.min(2.5, config.physarumAgentToFluid ?? 0.75));
    const trailAdvect = 0.55 * fluidToAgent;
    const maxForceOut = 85.0 * Math.max(0.25, Math.min(2.0, agentToFluid));
    const brushRadius = (config.radius ?? 4) / 100;

    const tunnel = config.tunnel ? 1 : 0;
    const inflow = config.inflow ?? 70;
    const cw = Math.max(1, canvas?.width || 1280);
    const ch = Math.max(1, canvas?.height || 800);
    const safeStrokeCount = strokesBuffer ? Math.max(0, Math.min(256, Math.floor(strokeCount ?? 0))) : 0;

    const phaseShift = (config.phase ?? 0) / 360;
    const opacity = Math.max(0, Math.min(1, config.physarumOpacity ?? 0.94));
    const saturation = config.saturation ?? 1.05;
    const exposure = config.exposure ?? 1.05;

    data.set([
      dt, time, agentCount, initFrom,
      sensorAngleRad, sensorDistPx, moveSpeed, turnSpeed,
      decayRate, diffuseWeight, depositScale, trailAdvect,
      fluidToAgent, agentToFluid, maxForceOut, brushRadius,
      trailW, trailH, FORCE_W, FORCE_H,
      tunnel, solidActive ? 1 : 0, inflow, doReset ? 1 : 0,
      cw, ch, cw / ch, safeStrokeCount,
      phaseShift, opacity, saturation, exposure
    ], 0);

    if (colors && colors.length >= 32) {
      data.set(colors.subarray ? colors.subarray(0, 32) : colors.slice(0, 32), 32);
    } else {
      data.set(defaultColors, 32);
    }
    device.queue.writeBuffer(paramsBuffer, 0, data);

    // Ensure draw bind group exists even if paused right after a solid change.
    getDrawGroup(solidView, trailIdx);

    if (dt === 0 && !doReset && agentCount <= initializedCount) {
      return;
    }

    const srcIdx = trailIdx;

    // 1. Clear atomic pheromone deposit & fluid-force accumulation buffers.
    const maxAtomicElems = Math.max(trailW * trailH, FORCE_W * FORCE_H * 2);
    pass.setPipeline(clearPipeline);
    pass.setBindGroup(0, getClearGroup());
    pass.dispatchWorkgroups(Math.ceil(maxAtomicElems / 256));

    // 2. Sense trail, steer stochastically, couple with fluid/strokes/SDF, deposit trail & force.
    pass.setPipeline(stepPipeline);
    pass.setBindGroup(0, getStepGroup(velocityView, solidView, activeStrokesBuf, srcIdx));
    pass.dispatchWorkgroups(Math.ceil(agentCount / 128));

    // 3. Diffuse + advect + evaporate trail map into ping-pong destination.
    pass.setPipeline(diffusePipeline);
    pass.setBindGroup(0, getDiffuseGroup(velocityView, solidView, srcIdx));
    pass.dispatchWorkgroups(Math.ceil(trailW / 8), Math.ceil(trailH / 8));

    // 4. Resolve fixed-point forceAtomic into energy-bounded rgba16float forceTex (320x200).
    pass.setPipeline(resolvePipeline);
    pass.setBindGroup(0, getResolveGroup(solidView));
    pass.dispatchWorkgroups(Math.ceil(FORCE_W / 8), Math.ceil(FORCE_H / 8));

    trailIdx = 1 - srcIdx;
    initializedCount = Math.max(doReset ? agentCount : initializedCount, agentCount);
    getDrawGroup(solidView, trailIdx);
  }

  function draw(pass) {
    if (!enabled || !trailViews || !drawGroups[trailIdx]) return;
    pass.setPipeline(renderPipeline);
    pass.setBindGroup(0, drawGroups[trailIdx]);
    pass.draw(3);
  }

  function getForceView() {
    return enabled && forceView ? forceView : null;
  }

  function isActive() {
    return enabled;
  }

  // What a kept instant needs from this engine (see keepState in solver.js).
  const keep = () => enabled && initializedCount
    ? { gpu: [[agentsBuffer, initializedCount * 16], trailTextures[trailIdx], forceTexture], memo: { initializedCount } } : null;
  function recall(memo) { ({ initializedCount } = memo); }

  return { update, draw, getForceView, isActive, keep, recall };
}
