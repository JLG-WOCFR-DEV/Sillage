// Verlet Cloth Flag, Luminous Silk Ribbons & Underwater Kelp (WebGPU).
// Coupled to Sillage's 2D Navier-Stokes MAC velocity field, SDF obstacles, and interactive strokes.
// Modes (config.ribbonsMode):
//   0 = Drapeau dans le vent (32x18 = 576 Verlet cloth mesh + flagpole + 6 constraint iterations)
//   1 = Rubans de soie (28 luminous tapered silk ribbons x 24 nodes = 672 nodes)
//   2 = Algues sous-marines (44 buoyant kelp fronds x 16 nodes = 704 nodes anchored at y = 0.99)
// Strictly lazy-allocated: zero GPU buffers, textures, or pipelines when !config.ribbonsEnabled.

import { readFloats } from "./contracts.js";

const FLAG_COLS = 32;
const FLAG_ROWS = 18;
const FLAG_NODES = FLAG_COLS * FLAG_ROWS; // 576
const FLAG_TOP = 0.26; // FLAG_TOP_Y in the shader
const FLAG_QUADS = (FLAG_COLS - 1) * (FLAG_ROWS - 1); // 527
const FLAG_VERTS = FLAG_QUADS * 6 + 18; // cloth mesh + flagpole shaft + finial + finial collar

const SILK_COUNT = 28;
const SILK_LEN = 24;
const SILK_NODES = SILK_COUNT * SILK_LEN; // 672
const SILK_VERTS = SILK_COUNT * (SILK_LEN - 1) * 6; // 3864

const KELP_COUNT = 44;
const KELP_LEN = 16;
const KELP_NODES = KELP_COUNT * KELP_LEN; // 704
const KELP_VERTS = KELP_COUNT * (KELP_LEN - 1) * 6; // 3960

const MAX_NODES = 704;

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

const ribbonsShader = /* wgsl */ `
struct RibbonParams {
  // dt, simTime, ribbonsMode (0/1/2), poleX
  simCfg: vec4f,
  // stiffness (0.3..2.0), drag (0.2..2.0), nodeCount, strokeCount
  physCfg: vec4f,
  // tunnel (0/1), solidEnabled (0/1), inflow, phaseShift
  boundsCfg: vec4f,
  // canvasAspect, tunnelShift, sunX, sunY
  viewCfg: vec4f,
  // exposure, saturation, brushRadius, brushForce
  styleCfg: vec4f,
  colors: array<vec4f, 8>,
  // where the hand pulls (x, y), held node (index + 1, 0 = none), height of the flag from its usual place
  hold: vec4f,
  // how far the pole has just moved (x, y), share of it that the free edge follows at once
  slide: vec4f,
}

struct Stroke {
  seg: vec4f,
  force: vec4f,
  style: vec4f,
  tint: vec4f,
}

struct VerletNode {
  pos: vec2f,
  prev: vec2f,
  rest: vec2f,
  pinned: f32,
  strand: f32,
  paramU: f32,
  paramV: f32,
  zDisp: f32,
  extra: f32,
}

@group(0) @binding(0) var<uniform> cfg: RibbonParams;
@group(0) @binding(1) var velocityTex: texture_2d<f32>;
@group(0) @binding(2) var solidTex: texture_2d<f32>;
@group(0) @binding(3) var linSampler: sampler;
@group(0) @binding(4) var<storage, read> strokesBuf: array<Stroke>;
@group(0) @binding(5) var<storage, read_write> nodesRW: array<VerletNode>;
@group(0) @binding(6) var<storage, read> nodesRO: array<VerletNode>;

const ASPECT: vec2f = vec2f(1.6, 1.0);
const INV_ASPECT: vec2f = vec2f(0.625, 1.0);
const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

const FLAG_COLS_U: u32 = 32u;
const FLAG_ROWS_U: u32 = 18u;
const FLAG_TOP_Y: f32 = 0.26;
const FLAG_BOT_Y: f32 = 0.64;
const FLAG_DX_PHYS: f32 = 0.60 / 31.0;
const FLAG_DY_PHYS: f32 = (0.64 - 0.26) / 17.0;

const SILK_COUNT_U: u32 = 28u;
const SILK_LEN_U: u32 = 24u;
const SILK_SEG_PHYS: f32 = 0.0185;

const KELP_COUNT_U: u32 = 44u;
const KELP_LEN_U: u32 = 16u;

fn hashU32(seedIn: u32) -> f32 {
  var x = seedIn;
  x = (x ^ (x >> 16u)) * 0x7feb352du;
  x = (x ^ (x >> 15u)) * 0x846ca68bu;
  return f32(x ^ (x >> 16u)) / 4294967296.0;
}

fn sampleSolidUv(uv: vec2f) -> vec4f {
  return textureSampleLevel(solidTex, linSampler, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0);
}

// MAC staggered velocity in UV/s: vel / vec2f(320, 200).
fn sampleVelocityUv(uv: vec2f) -> vec2f {
  if (cfg.boundsCfg.x > 0.5 && uv.x <= 0.0) {
    return vec2f(cfg.boundsCfg.z / 320.0, 0.0);
  }
  if (cfg.boundsCfg.y > 0.5 && sampleSolidUv(uv).g <= 0.0) {
    return vec2f(0.0);
  }
  let halfCell = 0.5 / vec2f(textureDimensions(velocityTex));
  let q = clamp(uv, vec2f(0.0), vec2f(1.0));
  let vx = textureSampleLevel(velocityTex, linSampler, q - vec2f(halfCell.x, 0.0), 0.0).x;
  let vy = textureSampleLevel(velocityTex, linSampler, q - vec2f(0.0, halfCell.y), 0.0).y;
  return vec2f(vx, vy) / vec2f(320.0, 200.0);
}

fn samplePalette(uRaw: f32) -> vec3f {
  let u = fract(uRaw + cfg.boundsCfg.w) * 8.0;
  let i0 = u32(u) & 7u;
  let i1 = (i0 + 1u) & 7u;
  return mix(cfg.colors[i0].rgb, cfg.colors[i1].rgb, fract(u));
}

fn pushOutSolid(uvIn: vec2f, margin: f32) -> vec2f {
  if (cfg.boundsCfg.y < 0.5) {
    return uvIn;
  }
  let s = sampleSolidUv(uvIn);
  if (s.g < margin) {
    let nLen = length(s.ba);
    if (nLen > 1e-4) {
      let nDir = s.ba / nLen;
      return clamp(uvIn + nDir * (margin - s.g + 0.0015) * INV_ASPECT, vec2f(0.002), vec2f(0.998));
    }
  }
  return uvIn;
}

fn distToSegment(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}

fn strokeForceAt(uv: vec2f) -> vec2f {
  let sCount = min(u32(cfg.physCfg.w), 256u);
  let baseR = max(cfg.styleCfg.z, 0.02);
  var acc = vec2f(0.0);
  for (var si = 0u; si < sCount; si++) {
    let st = strokesBuf[si];
    let kind = u32(st.style.x + 0.5);
    let rad = baseR * max(st.force.w, 0.3) * 1.5;
    let pPhys = uv * ASPECT;
    let aPhys = st.seg.xy * ASPECT;
    let bPhys = st.seg.zw * ASPECT;
    let d = distToSegment(pPhys, aPhys, bPhys);
    if (d > rad * 2.5) {
      continue;
    }
    let w = exp(-(d * d) / max(rad * rad * 0.75, 1e-5));
    if (kind == 0u) {
      // Brush stroke: direct velocity push + gentle parting radial push
      let mid = 0.5 * (aPhys + bPhys);
      let away = pPhys - mid;
      let awayDir = away / max(length(away), 1e-4);
      acc += (st.force.xy / 200.0) * w * 1.6 + awayDir * w * 0.14;
    } else if (kind == 1u) {
      let dv = pPhys - aPhys;
      let tang = vec2f(-dv.y, dv.x) / max(length(dv), 1e-4);
      acc += tang * st.force.z * st.style.w * w * 0.7;
    } else if (kind == 2u) {
      let dv = aPhys - pPhys;
      acc += (dv / max(length(dv), 1e-4)) * st.style.w * w * 0.6;
    } else if (kind == 3u) {
      acc += st.force.xy * st.style.w * w * 0.5;
    }
  }
  return acc;
}

@compute @workgroup_size(64)
fn initNodes(@builtin(global_invocation_id) id: vec3u) {
  let idx = id.x;
  let total = u32(cfg.physCfg.z);
  if (idx >= total) {
    return;
  }

  let rMode = u32(cfg.simCfg.z + 0.5);
  let poleX = cfg.simCfg.w;
  var n: VerletNode;

  if (rMode == 0u) {
    // Mode 0: 32x18 cloth flag pinned on left edge at x = poleX
    let col = idx % FLAG_COLS_U;
    let row = idx / FLAG_COLS_U;
    let u = f32(col) / f32(FLAG_COLS_U - 1u);
    let v = f32(row) / f32(FLAG_ROWS_U - 1u);
    let px = poleX + (f32(col) * FLAG_DX_PHYS) * INV_ASPECT.x;
    let py = cfg.hold.w + mix(FLAG_TOP_Y, FLAG_BOT_Y, v) + sin(u * 5.0 + v * 1.2) * 0.008 * u;
    n.pos = vec2f(px, py);
    n.prev = n.pos;
    n.rest = vec2f(poleX, cfg.hold.w + mix(FLAG_TOP_Y, FLAG_BOT_Y, v));
    n.pinned = select(0.0, 1.0, col == 0u);
    n.strand = f32(row);
    n.paramU = u;
    n.paramV = v;
    n.zDisp = sin(u * 6.0) * 0.35 * u;
    n.extra = 0.0;
  } else if (rMode == 1u) {
    // Mode 1: 28 luminous silk ribbons x 24 nodes
    let strandIdx = idx / SILK_LEN_U;
    let nodeIdx = idx % SILK_LEN_U;
    let u = f32(nodeIdx) / f32(SILK_LEN_U - 1u);
    let h1 = hashU32(strandIdx * 193u + 11u);
    let h2 = hashU32(strandIdx * 359u + 23u);
    let h3 = hashU32(strandIdx * 577u + 41u);

    let tunnel = cfg.boundsCfg.x > 0.5;
    let startX = select(0.14 + 0.72 * h1, 0.08 + 0.78 * h1, tunnel);
    let startY = 0.12 + 0.76 * h2;
    let initAng = select(h3 * TAU, (h3 - 0.5) * 0.55, tunnel);
    let dir = vec2f(cos(initAng), sin(initAng));
    let segOff = dir * (f32(nodeIdx) * SILK_SEG_PHYS) * INV_ASPECT;
    let wave = vec2f(-dir.y, dir.x) * sin(u * 6.283 + h3 * 6.0) * 0.012 * INV_ASPECT;
    let p = clamp(vec2f(startX, startY) - segOff + wave, vec2f(0.02), vec2f(0.98));

    n.pos = p;
    n.prev = p;
    n.rest = vec2f(startX, startY);
    n.pinned = 0.0;
    n.strand = f32(strandIdx);
    n.paramU = u;
    n.paramV = fract((f32(strandIdx) + 0.25) / f32(SILK_COUNT_U));
    n.zDisp = 0.0;
    n.extra = 0.75 + 0.50 * h3; // per-ribbon width multiplier
  } else {
    // Mode 2: 44 underwater kelp fronds x 16 nodes anchored at y = 0.99
    let strandIdx = idx / KELP_LEN_U;
    let nodeIdx = idx % KELP_LEN_U;
    let u = f32(nodeIdx) / f32(KELP_LEN_U - 1u);
    let h1 = hashU32(strandIdx * 233u + 17u);
    let h2 = hashU32(strandIdx * 419u + 31u);
    let h3 = hashU32(strandIdx * 653u + 59u);

    let rootX = clamp(0.035 + (f32(strandIdx) + 0.5 + (h1 - 0.5) * 0.65) * (0.93 / f32(KELP_COUNT_U)), 0.03, 0.97);
    let frondHeight = 0.22 + 0.34 * h2; // physical height
    let segLen = frondHeight / f32(KELP_LEN_U - 1u);
    let sway = sin(u * 3.8 + h3 * TAU) * 0.014 * u;
    let p = vec2f(rootX + sway, 0.99 - f32(nodeIdx) * segLen);

    n.pos = p;
    n.prev = p;
    n.rest = vec2f(rootX, 0.99);
    n.pinned = select(0.0, 1.0, nodeIdx == 0u);
    n.strand = f32(strandIdx);
    n.paramU = u;
    n.paramV = fract(h3 * 0.65 + f32(strandIdx) * 0.037);
    n.zDisp = 0.0;
    n.extra = segLen; // per-frond segment length
  }

  nodesRW[idx] = n;
}

@compute @workgroup_size(64)
fn integrateNodes(@builtin(global_invocation_id) id: vec3u) {
  let idx = id.x;
  let total = u32(cfg.physCfg.z);
  if (idx >= total) {
    return;
  }

  // The flag goes with its pole, its free edge a little later.
  if (any(cfg.slide.xy != vec2f(0.0))) {
    let moved = cfg.slide.xy * mix(1.0, cfg.slide.z, nodesRW[idx].paramU);
    nodesRW[idx].pos += moved;
    nodesRW[idx].prev += moved;
    nodesRW[idx].rest += cfg.slide.xy;
  }

  let dt = clamp(cfg.simCfg.x, 0.0, 0.033);
  if (dt <= 0.0) {
    return;
  }

  var n = nodesRW[idx];
  let simTime = cfg.simCfg.y;
  let rMode = u32(cfg.simCfg.z + 0.5);
  let dragGain = clamp(cfg.physCfg.y, 0.2, 2.0);
  let tunnel = cfg.boundsCfg.x > 0.5;

  if (n.pinned > 0.5) {
    if (rMode == 0u) {
      let poleX = cfg.simCfg.w;
      n.pos = vec2f(poleX, n.rest.y);
      n.prev = n.pos;
    } else {
      n.pos = n.rest;
      n.prev = n.rest;
    }
    nodesRW[idx] = n;
    return;
  }

  let vFluidUv = sampleVelocityUv(n.pos);
  let strokePhys = strokeForceAt(n.pos);
  let strokeUv = strokePhys * INV_ASPECT;

  var velUv = (n.pos - n.prev) / max(dt, 1e-4);
  // Clamp runaway velocity
  let vSpd = length(velUv * ASPECT);
  if (vSpd > 2.2) {
    velUv *= 2.2 / vSpd;
  }

  if (rMode == 0u) {
    // --- Mode 0: Cloth Flag ---
    let u = n.paramU;
    let v = n.paramV;
    // Gentle baseline breeze + real fluid advection
    let baseWind = vec2f(select(0.11, 0.18, tunnel), 0.0);
    let flutter = vec2f(
      0.015 * sin(simTime * 5.2 - u * 7.5 + v * 2.0),
      0.045 * sin(simTime * 6.8 - u * 9.5 + v * 1.4) * u
    );
    let targetVel = vFluidUv * (0.95 + 0.45 * dragGain) + baseWind + flutter + strokeUv * 1.6;
    let dragAlpha = 1.0 - exp(-dt * (4.2 * dragGain));
    velUv = mix(velUv * 0.985, targetVel, dragAlpha);
    // Subtle gravity sag
    velUv.y += 0.042 * dt;

    n.prev = n.pos;
    // Free to leave the picture: the pole can stand near an edge.
    n.pos = clamp(n.pos + velUv * dt, vec2f(-0.5), vec2f(1.5));

    // Billowing 2.5D out-of-plane z-wave driven by local speed + phase travel
    let waveAmp = clamp(0.28 + length(vFluidUv * ASPECT) * 0.95, 0.25, 1.25);
    n.zDisp = sin(simTime * 6.4 - u * 10.5 + v * 2.2) * waveAmp * pow(u, 0.72);
  } else if (rMode == 1u) {
    // --- Mode 1: Silk Ribbons ---
    let nodeIdx = idx % SILK_LEN_U;
    let sIdx = n.strand;
    let isHead = nodeIdx == 0u;

    // Gentle curl-like ambient swirl so silk stays graceful even in calm fluid
    let swirl = vec2f(
      cos(simTime * 0.65 + sIdx * 1.37 + n.pos.y * 4.5),
      sin(simTime * 0.58 + sIdx * 2.11 + n.pos.x * 4.5)
    ) * select(0.025, 0.055, isHead) * INV_ASPECT;

    let fluidWeight = select(0.92, 1.15, isHead) * (0.65 + 0.55 * dragGain);
    let targetVel = vFluidUv * fluidWeight + swirl + strokeUv * 2.2;
    let dragAlpha = 1.0 - exp(-dt * select(5.0, 6.2, isHead) * dragGain);
    velUv = mix(velUv * 0.98, targetVel, dragAlpha);

    n.prev = n.pos;
    n.pos += velUv * dt;

    // Soft containment for non-tunnel mode (tunnel wrapping handled cleanly per-strand in solveConstraints)
    if (!tunnel) {
      if (n.pos.x < 0.02) { n.pos.x = 0.02; }
      if (n.pos.x > 0.98) { n.pos.x = 0.98; }
      if (n.pos.y < 0.02) { n.pos.y = 0.02; }
      if (n.pos.y > 0.98) { n.pos.y = 0.98; }
    } else {
      n.pos.y = clamp(n.pos.y, 0.02, 0.98);
    }

    n.zDisp = sin(simTime * 3.8 - n.paramU * 8.0 + sIdx * 1.7) * 0.5;
  } else {
    // --- Mode 2: Underwater Kelp ---
    let u = n.paramU;
    let sIdx = n.strand;
    let sway = vec2f(
      sin(simTime * 1.65 + sIdx * 0.92 - u * 4.2) * 0.028 * u,
      0.0
    );
    let targetVel = vFluidUv * (0.85 * dragGain) + sway + strokeUv * 2.6;
    let dragAlpha = 1.0 - exp(-dt * (5.2 * dragGain));
    velUv = mix(velUv * 0.96, targetVel, dragAlpha);
    // Upward buoyancy (-Y in UV space!)
    velUv.y -= (0.48 + 0.25 * u) * dt;

    n.prev = n.pos;
    n.pos = clamp(n.pos + velUv * dt, vec2f(0.01, 0.02), vec2f(0.99, 0.992));
    n.zDisp = sin(simTime * 2.4 + sIdx * 1.3 - u * 5.0) * 0.35 * u;
  }

  if (idx + 1u == u32(cfg.hold.z)) {
    var goal = cfg.hold.xy;
    if (rMode == 2u) {
      // A frond stays rooted: the hand pulls it no further than its length.
      let away = (goal - n.rest) * ASPECT;
      let reach = f32(idx % KELP_LEN_U) * n.extra;
      goal = n.rest + away * min(1.0, reach / max(length(away), 1e-4)) * INV_ASPECT;
    }
    n.pos = mix(n.prev, goal, 1.0 - exp(-dt * 25.0));
  }

  nodesRW[idx] = n;
}

fn relaxLink(iA: u32, iB: u32, restPhys: f32, stiff: f32) {
  var a = nodesRW[iA];
  var b = nodesRW[iB];
  let pA = a.pos * ASPECT;
  let pB = b.pos * ASPECT;
  let diff = pB - pA;
  let d = length(diff);
  if (d < 1e-6) {
    return;
  }
  let err = (d - restPhys) / d;
  let pinA = a.pinned > 0.5;
  let pinB = b.pinned > 0.5;
  if (pinA && pinB) {
    return;
  }
  let corr = diff * (err * stiff);
  if (pinA) {
    b.pos = (pB - corr) * INV_ASPECT;
    nodesRW[iB] = b;
  } else if (pinB) {
    a.pos = (pA + corr) * INV_ASPECT;
    nodesRW[iA] = a;
  } else {
    a.pos = (pA + corr * 0.5) * INV_ASPECT;
    b.pos = (pB - corr * 0.5) * INV_ASPECT;
    nodesRW[iA] = a;
    nodesRW[iB] = b;
  }
}

// Mode 0: the 32x18 cloth, solved by 64 threads at once in workgroup memory. The links are split into
// eight colours (horizontal, vertical and two diagonals, even then odd); no two links of a colour share
// a node, so each colour is an exact parallel Gauss-Seidel pass and the result does not depend on timing.
const FLAG_NODES_U: u32 = FLAG_COLS_U * FLAG_ROWS_U;
const FLAG_ITERATIONS: u32 = 16u;
var<workgroup> cloth: array<vec2f, FLAG_NODES_U>; // physical units (uv * ASPECT)

fn relaxCloth(iA: u32, iB: u32, pinA: bool, restPhys: f32, stiff: f32) {
  let pA = cloth[iA];
  let pB = cloth[iB];
  let diff = pB - pA;
  let d = length(diff);
  if (d < 1e-6) {
    return;
  }
  let corr = diff * ((d - restPhys) / d * stiff);
  if (pinA) {
    cloth[iB] = pB - corr;
  } else {
    cloth[iA] = pA + corr * 0.5;
    cloth[iB] = pB - corr * 0.5;
  }
}

@compute @workgroup_size(64)
fn solveCloth(@builtin(local_invocation_index) lid: u32) {
  let stiffScale = clamp(cfg.physCfg.x, 0.3, 2.0);
  let kStruct = clamp(0.68 + 0.16 * stiffScale, 0.45, 0.96);
  let kShear = clamp(0.28 * stiffScale, 0.12, 0.52);
  let diagPhys = sqrt(FLAG_DX_PHYS * FLAG_DX_PHYS + FLAG_DY_PHYS * FLAG_DY_PHYS);
  let poleX = cfg.simCfg.w;

  for (var i = lid; i < FLAG_NODES_U; i += 64u) {
    cloth[i] = nodesRW[i].pos * ASPECT;
  }
  workgroupBarrier();

  for (var iter = 0u; iter < FLAG_ITERATIONS; iter++) {
    // Horizontal links, even then odd columns
    for (var odd = 0u; odd < 2u; odd++) {
      let perRow = 16u - odd;
      for (var k = lid; k < perRow * FLAG_ROWS_U; k += 64u) {
        let c = (k % perRow) * 2u + odd;
        let i = (k / perRow) * FLAG_COLS_U + c;
        relaxCloth(i, i + 1u, c == 0u, FLAG_DX_PHYS, kStruct);
      }
      workgroupBarrier();
    }
    // Vertical links, even then odd rows (the pinned column is put back at the end of the iteration)
    for (var odd = 0u; odd < 2u; odd++) {
      for (var k = lid; k < (9u - odd) * FLAG_COLS_U; k += 64u) {
        let i = ((k / FLAG_COLS_U) * 2u + odd) * FLAG_COLS_U + k % FLAG_COLS_U;
        relaxCloth(i, i + FLAG_COLS_U, false, FLAG_DY_PHYS, kStruct);
      }
      workgroupBarrier();
    }
    // Diagonal shear links (prevents cloth collapse & creates crisp diagonal folds)
    for (var pass_ = 0u; pass_ < 4u; pass_++) {
      let odd = pass_ & 1u;
      let falling = pass_ < 2u;
      for (var k = lid; k < (9u - odd) * (FLAG_COLS_U - 1u); k += 64u) {
        let c = k % (FLAG_COLS_U - 1u);
        let i = ((k / (FLAG_COLS_U - 1u)) * 2u + odd) * FLAG_COLS_U + c;
        if (falling) {
          relaxCloth(i, i + FLAG_COLS_U + 1u, c == 0u, diagPhys, kShear);
        } else {
          relaxCloth(i + FLAG_COLS_U, i + 1u, c == 0u, diagPhys, kShear);
        }
      }
      workgroupBarrier();
    }
    // Pin left hoist & push out of SDF obstacles
    for (var i = lid; i < FLAG_NODES_U; i += 64u) {
      if (i % FLAG_COLS_U == 0u) {
        let v = f32(i / FLAG_COLS_U) / f32(FLAG_ROWS_U - 1u);
        cloth[i] = vec2f(poleX, cfg.hold.w + mix(FLAG_TOP_Y, FLAG_BOT_Y, v)) * ASPECT;
      } else {
        let uv = pushOutSolid(cloth[i] * INV_ASPECT, 0.012);
        cloth[i] = clamp(uv, vec2f(-0.5), vec2f(1.5)) * ASPECT;
      }
    }
    workgroupBarrier();
  }

  for (var i = lid; i < FLAG_NODES_U; i += 64u) {
    nodesRW[i].pos = cloth[i] * INV_ASPECT;
  }
}

@compute @workgroup_size(64)
fn solveConstraints(@builtin(global_invocation_id) id: vec3u) {
  let rMode = u32(cfg.simCfg.z + 0.5);
  let stiffScale = clamp(cfg.physCfg.x, 0.3, 2.0);
  let tunnel = cfg.boundsCfg.x > 0.5;

  if (rMode == 1u) {
    // Mode 1: Per-strand solver for 28 silk ribbons (24 nodes each, 6 iterations)
    let strandIdx = id.x;
    if (strandIdx >= SILK_COUNT_U) {
      return;
    }
    let base = strandIdx * SILK_LEN_U;
    let kDist = clamp(0.72 + 0.14 * stiffScale, 0.5, 0.96);
    let kBend = clamp(0.18 * stiffScale, 0.05, 0.36);

    // Clean tunnel wrap: if head exits right edge, respawn entire ribbon smoothly at left inlet
    if (tunnel) {
      let head = nodesRW[base];
      if (head.pos.x > 1.06 || head.pos.x < -0.08) {
        let hY = hashU32(strandIdx * 823u + u32(cfg.simCfg.y * 60.0) * 43u + 9u);
        let newY = 0.08 + 0.84 * hY;
        for (var k = 0u; k < SILK_LEN_U; k++) {
          var nk = nodesRW[base + k];
          let px = -0.01 - f32(k) * SILK_SEG_PHYS * INV_ASPECT.x * 0.7;
          nk.pos = vec2f(px, newY);
          nk.prev = nk.pos;
          nodesRW[base + k] = nk;
        }
      }
    }

    for (var iter = 0u; iter < 6u; iter++) {
      for (var k = 0u; k < SILK_LEN_U - 1u; k++) {
        relaxLink(base + k, base + k + 1u, SILK_SEG_PHYS, kDist);
      }
      // Subtle bending smoothness (2-hop link)
      for (var k = 0u; k < SILK_LEN_U - 2u; k++) {
        relaxLink(base + k, base + k + 2u, SILK_SEG_PHYS * 1.96, kBend);
      }
      for (var k = 0u; k < SILK_LEN_U; k++) {
        var nk = nodesRW[base + k];
        nk.pos = pushOutSolid(nk.pos, 0.010);
        if (!tunnel) {
          nk.pos = clamp(nk.pos, vec2f(0.012), vec2f(0.988));
        } else {
          nk.pos.y = clamp(nk.pos.y, 0.015, 0.985);
        }
        nodesRW[base + k] = nk;
      }
    }
  } else {
    // Mode 2: Per-frond solver for 44 underwater kelp fronds (16 nodes each, 6 iterations)
    let strandIdx = id.x;
    if (strandIdx >= KELP_COUNT_U) {
      return;
    }
    let base = strandIdx * KELP_LEN_U;
    let segLen = nodesRW[base].extra;
    let kDist = clamp(0.75 + 0.12 * stiffScale, 0.55, 0.96);
    let kBend = clamp(0.22 * stiffScale, 0.08, 0.42);

    for (var iter = 0u; iter < 6u; iter++) {
      var root = nodesRW[base];
      root.pos = root.rest;
      nodesRW[base] = root;

      for (var k = 0u; k < KELP_LEN_U - 1u; k++) {
        relaxLink(base + k, base + k + 1u, segLen, kDist);
      }
      for (var k = 0u; k < KELP_LEN_U - 2u; k++) {
        relaxLink(base + k, base + k + 2u, segLen * 1.95, kBend);
      }
      for (var k = 1u; k < KELP_LEN_U; k++) {
        var nk = nodesRW[base + k];
        nk.pos = pushOutSolid(nk.pos, 0.010);
        nk.pos = clamp(nk.pos, vec2f(0.008, 0.02), vec2f(0.992, 0.992));
        nodesRW[base + k] = nk;
      }
    }
  }
}

struct VsOut {
  @builtin(position) clipPos: vec4f,
  @location(0) uvCoord: vec2f,   // (u along strand/cloth, v across cloth or -1..1 across ribbon)
  @location(1) worldUv: vec2f,   // domain UV
  @location(2) surfNorm: vec3f,  // 2.5D surface normal
  @location(3) metaData: vec4f,  // (modeId, strandHue, zDisp, partFlag: 0=cloth/ribbon, 1=pole, 2=finial)
}

fn uvToClip(uv: vec2f) -> vec4f {
  let aspect = max(cfg.viewCfg.x, 0.2);
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
  let shift = cfg.viewCfg.y;
  let ndc = (uv - 0.5 - vec2f(0.0, shift)) * vec2f(2.0, -2.0) / scale;
  return vec4f(ndc, 0.0, 1.0);
}

fn flagNodePos(c: u32, r: u32) -> vec3f {
  let n = nodesRO[r * FLAG_COLS_U + c];
  return vec3f(n.pos * ASPECT, n.zDisp * 0.065);
}

fn flagNodeNormal(c: u32, r: u32) -> vec3f {
  let cL = select(c - 1u, 0u, c == 0u);
  let cR = min(c + 1u, FLAG_COLS_U - 1u);
  let rU = select(r - 1u, 0u, r == 0u);
  let rD = min(r + 1u, FLAG_ROWS_U - 1u);
  let du = flagNodePos(cR, r) - flagNodePos(cL, r);
  let dv = flagNodePos(c, rD) - flagNodePos(c, rU);
  // Cross product pointing toward viewer (+Z)
  let cr = cross(dv, du);
  let lenC = length(cr);
  if (lenC < 1e-6) {
    return vec3f(0.0, 0.0, 1.0);
  }
  var nrm = cr / lenC;
  if (nrm.z < 0.0) {
    nrm = -nrm;
  }
  return nrm;
}

@vertex
fn vsRibbons(@builtin(vertex_index) vIdx: u32) -> VsOut {
  let rMode = u32(cfg.simCfg.z + 0.5);
  var res: VsOut;

  // Quad triangle corner lookup: (0,0), (1,0), (0,1), (0,1), (1,0), (1,1)
  let cornerTable = array<vec2u, 6>(
    vec2u(0u, 0u), vec2u(1u, 0u), vec2u(0u, 1u),
    vec2u(0u, 1u), vec2u(1u, 0u), vec2u(1u, 1u)
  );

  if (rMode == 0u) {
    // --- Mode 0: Cloth Flag + Flagpole ---
    let clothVerts = (FLAG_COLS_U - 1u) * (FLAG_ROWS_U - 1u) * 6u;
    if (vIdx < clothVerts) {
      let quadIdx = vIdx / 6u;
      let triV = vIdx % 6u;
      let corner = cornerTable[triV];
      let qCol = quadIdx % (FLAG_COLS_U - 1u);
      let qRow = quadIdx / (FLAG_COLS_U - 1u);
      let c = qCol + corner.x;
      let r = qRow + corner.y;
      let n = nodesRO[r * FLAG_COLS_U + c];
      let nrm = flagNodeNormal(c, r);

      // Seen slightly from above: the out-of-plane wave also ripples the outline, more towards the free edge.
      let seen = n.pos + vec2f(0.0, n.zDisp * 0.024 * smoothstep(0.0, 0.55, n.paramU));
      res.clipPos = uvToClip(seen);
      res.uvCoord = vec2f(n.paramU, n.paramV);
      res.worldUv = seen;
      res.surfNorm = nrm;
      res.metaData = vec4f(0.0, 0.0, n.zDisp, 0.0);
      return res;
    }

    // Flagpole hardware (18 vertices = 3 quads: pole shaft, golden finial orb, top collar)
    let pLocal = vIdx - clothVerts;
    let pQuad = pLocal / 6u;
    let corner = cornerTable[pLocal % 6u];
    let poleX = cfg.simCfg.w;

    var uvP = vec2f(poleX, 0.5);
    var localUv = vec2f(f32(corner.x) * 2.0 - 1.0, f32(corner.y) * 2.0 - 1.0);
    var partId = 1.0;

    if (pQuad == 0u) {
      // Vertical pole shaft
      let halfW = 0.0042 * INV_ASPECT.x;
      uvP = vec2f(poleX + localUv.x * halfW, mix(0.225 + cfg.hold.w, 0.96, f32(corner.y)));
      partId = 1.0;
    } else if (pQuad == 1u) {
      // Golden finial orb at top of pole
      let rad = 0.013;
      uvP = vec2f(poleX + localUv.x * rad * INV_ASPECT.x, 0.215 + cfg.hold.w + localUv.y * rad);
      partId = 2.0;
    } else {
      // Base pedestal collar
      let halfW = 0.016 * INV_ASPECT.x;
      uvP = vec2f(poleX + localUv.x * halfW, mix(0.945, 0.975, f32(corner.y)));
      partId = 1.0;
    }

    res.clipPos = uvToClip(uvP);
    res.uvCoord = localUv;
    res.worldUv = uvP;
    res.surfNorm = vec3f(localUv.x * 0.7, 0.0, 0.7);
    res.metaData = vec4f(0.0, 0.0, 0.0, partId);
    return res;
  }

  // --- Mode 1 (Silk Ribbons) & Mode 2 (Underwater Kelp) ---
  let isKelp = rMode == 2u;
  let strandLen = select(SILK_LEN_U, KELP_LEN_U, isKelp);
  let segsPerStrand = strandLen - 1u;
  let quadIdx = vIdx / 6u;
  let triV = vIdx % 6u;
  let corner = cornerTable[triV];

  let strandIdx = quadIdx / segsPerStrand;
  let segIdx = quadIdx % segsPerStrand;
  let base = strandIdx * strandLen;

  let k = segIdx + corner.x;
  let side = f32(corner.y) * 2.0 - 1.0; // -1..+1 across ribbon width

  let nCur = nodesRO[base + k];
  let kPrev = select(k - 1u, 0u, k == 0u);
  let kNext = min(k + 1u, strandLen - 1u);
  let pPrev = nodesRO[base + kPrev].pos * ASPECT;
  let pNext = nodesRO[base + kNext].pos * ASPECT;
  let tang = pNext - pPrev;
  let tLen = length(tang);
  let dir = select(vec2f(1.0, 0.0), tang / tLen, tLen > 1e-5);
  let perp = vec2f(-dir.y, dir.x);

  let u = nCur.paramU;
  var halfWidth = 0.008;
  if (isKelp) {
    // Organic kelp blade: slightly narrow at stem, broad undulating blade, pointed tip
    let bladeEnv = sin(pow(u, 0.72) * PI);
    let scallop = 1.0 + 0.18 * sin(u * 16.0 + nCur.strand * 2.3);
    halfWidth = (0.0045 + 0.0115 * bladeEnv * scallop) * (0.75 + 0.45 * fract(nCur.paramV * 3.7));
  } else {
    // Luminous silk ribbon: graceful taper at head and long flowing tail
    let taper = pow(sin(clamp(u, 0.0, 1.0) * PI), 0.58);
    halfWidth = (0.0022 + 0.011 * taper) * nCur.extra;
  }

  let pPhys = nCur.pos * ASPECT + perp * (side * halfWidth);
  let worldUv = pPhys * INV_ASPECT;

  // Cylindrical 2.5D normal across ribbon width
  let nz = sqrt(max(0.08, 1.0 - side * side * 0.78));
  let nrm = normalize(vec3f(perp.x * side * 0.82, -perp.y * side * 0.82, nz));

  res.clipPos = uvToClip(worldUv);
  res.uvCoord = vec2f(u, side);
  res.worldUv = worldUv;
  res.surfNorm = nrm;
  res.metaData = vec4f(f32(rMode), nCur.paramV, nCur.zDisp, 0.0);
  return res;
}

@fragment
@diagnostic(off, derivative_uniformity) // the kind of drawing is the same over a whole triangle
fn fsRibbons(inV: VsOut) -> @location(0) vec4f {
  let rMode = u32(inV.metaData.x + 0.5);
  let partId = u32(inV.metaData.w + 0.5);
  let sunPhys = vec2f(cfg.viewCfg.z, cfg.viewCfg.w) * ASPECT;
  let pPhys = inV.worldUv * ASPECT;
  let toSun = sunPhys - pPhys;
  let lightDir = normalize(vec3f(toSun.x, -toSun.y, 0.88));
  let viewDir = vec3f(0.0, 0.0, 1.0);
  let halfVec = normalize(lightDir + viewDir);

  var col = vec3f(0.0);
  var alpha = 1.0;

  if (rMode == 0u) {
    if (partId == 1u) {
      // Brushed metallic flagpole shaft
      let xCyl = clamp(inV.uvCoord.x, -1.0, 1.0);
      let nz = sqrt(max(0.05, 1.0 - xCyl * xCyl));
      let nPole = normalize(vec3f(xCyl, 0.0, nz));
      let ndl = max(dot(nPole, lightDir), 0.0);
      let spec = pow(max(dot(nPole, halfVec), 0.0), 48.0);
      let metalBase = vec3f(0.58, 0.62, 0.68);
      col = metalBase * (0.35 + 0.85 * ndl) + vec3f(0.95, 0.96, 1.0) * spec * 0.75;
      alpha = 1.0 - smoothstep(0.84, 1.0, abs(xCyl));
    } else if (partId == 2u) {
      // Golden finial orb
      let r2 = dot(inV.uvCoord, inV.uvCoord);
      if (r2 > 1.0) {
        discard;
      }
      let nz = sqrt(max(0.02, 1.0 - r2));
      let nOrb = normalize(vec3f(inV.uvCoord.x, -inV.uvCoord.y, nz));
      let ndl = max(dot(nOrb, lightDir), 0.0);
      let spec = pow(max(dot(nOrb, halfVec), 0.0), 64.0);
      let gold = vec3f(0.96, 0.78, 0.32);
      col = gold * (0.32 + 0.92 * ndl) + vec3f(1.0, 0.96, 0.84) * spec * 0.95;
      alpha = 1.0 - smoothstep(0.82, 1.0, sqrt(r2));
    } else {
      // --- Shaded 2.5D Billowing Silk/Satin Flag ---
      let u = inV.uvCoord.x;
      let v = inV.uvCoord.y;
      let nrm = normalize(inV.surfNorm);
      let ndl = max(dot(nrm, lightDir), 0.0);
      let backLit = max(dot(-nrm, lightDir), 0.0);
      let spec = pow(max(dot(nrm, halfVec), 0.0), 28.0);
      let fresnel = pow(1.0 - max(dot(nrm, viewDir), 0.0), 2.8);

      // Rich palette gradient + subtle satin diagonal weave & hem trim
      let palA = samplePalette(0.10 + u * 0.52 + v * 0.14);
      let palB = samplePalette(0.56 + u * 0.35 - v * 0.18);
      let band = smoothstep(0.32, 0.68, 0.5 + 0.5 * sin(v * PI * 2.0 - u * 1.4));
      // The palette is made of light; as a dyed fabric it must be darker, so folds and sheen keep room to show.
      var fabric = mix(max(palA, vec3f(0.10)), max(palB, vec3f(0.12)), band * 0.55);
      fabric = pow(fabric, vec3f(1.45)) * 0.80;

      // Subtle gold/bright hem border along top, bottom, and fly edge
      let borderDist = min(min(v, 1.0 - v), (1.0 - u) * 1.4);
      let hemLine = 1.0 - smoothstep(0.018, 0.042, borderDist);
      let hemCol = mix(vec3f(0.98, 0.92, 0.76), samplePalette(0.82), 0.45) * 0.74;
      fabric = mix(fabric, hemCol, hemLine * 0.58);

      // Fine silk weave shimmer
      let weave = 0.96 + 0.04 * sin(u * 140.0) * sin(v * 85.0);
      let foldShade = 0.46 + 0.62 * clamp(inV.metaData.z * 0.7 + 0.5, 0.0, 1.0);
      let diff = fabric * weave * foldShade * (0.34 + 0.88 * ndl);
      let sss = fabric * backLit * 0.38;
      let sheen = mix(fabric, vec3f(1.0, 0.98, 0.94), 0.62) * (spec * 0.34 + fresnel * 0.22);
      col = diff + sss + sheen;
      // The outline fades over the last pixel of the cloth: no steps along it.
      let rim = min(inV.uvCoord, 1.0 - inV.uvCoord) / max(fwidth(inV.uvCoord), vec2f(1e-6));
      alpha = clamp(min(rim.x, rim.y), 0.0, 1.0);
    }
  } else if (rMode == 1u) {
    // --- Luminous Silk Ribbons ---
    let u = inV.uvCoord.x;
    let across = abs(inV.uvCoord.y);
    let edgeAlpha = 1.0 - smoothstep(0.68, 1.0, across);
    let tipFade = smoothstep(0.0, 0.08, u) * smoothstep(1.0, 0.82, u);
    alpha = edgeAlpha * (0.28 + 0.64 * tipFade);
    if (alpha <= 0.005) {
      discard;
    }

    let nrm = normalize(inV.surfNorm);
    let ndl = max(dot(nrm, lightDir), 0.0);
    let spec = pow(max(dot(nrm, halfVec), 0.0), 36.0);
    let coreGlow = exp(-across * across * 3.8);

    // Palette iridescence along length & across strand
    let hue = inV.metaData.y + u * 0.34 + inV.metaData.z * 0.08;
    let palMain = max(samplePalette(hue), vec3f(0.14)) * 1.32;
    let palIridesc = max(samplePalette(hue + 0.28), vec3f(0.18)) * 1.38;
    let baseSilk = mix(palMain, palIridesc, smoothstep(0.15, 0.85, across) * 0.65);

    col = baseSilk * (0.48 + 0.72 * ndl)
        + mix(baseSilk, vec3f(1.0, 0.97, 0.92), 0.65) * (spec * 0.72 + coreGlow * 0.34);
  } else {
    // --- Underwater Kelp Fronds ---
    let u = inV.uvCoord.x;
    let across = abs(inV.uvCoord.y);
    let edgeAlpha = 1.0 - smoothstep(0.66, 1.0, across);
    let tipAlpha = 1.0 - smoothstep(0.90, 1.0, u);
    alpha = edgeAlpha * (0.76 + 0.18 * tipAlpha);
    if (alpha <= 0.005) {
      discard;
    }

    let nrm = normalize(inV.surfNorm);
    let ndl = max(dot(nrm, lightDir), 0.0);
    let spec = pow(max(dot(nrm, halfVec), 0.0), 20.0);

    // Lush emerald/jade blended with active palette
    let palTint = max(samplePalette(inV.metaData.y + u * 0.22), vec3f(0.08));
    let emeraldRoot = vec3f(0.04, 0.30, 0.22);
    let emeraldTip = vec3f(0.18, 0.76, 0.48);
    let kelpBase = mix(emeraldRoot, emeraldTip, pow(u, 0.75));
    let frondCol = mix(kelpBase, palTint * 1.15, 0.34);

    // Central midrib vein & translucent backlit edge glow
    let vein = 1.0 - smoothstep(0.05, 0.22, across);
    let rimTranslucent = smoothstep(0.35, 0.92, across) * (0.35 + 0.65 * ndl);
    let veinCol = mix(frondCol * 0.72, vec3f(0.55, 0.92, 0.68), 0.35);
    var surf = mix(frondCol, veinCol, vein * 0.55);
    col = surf * (0.38 + 0.82 * ndl)
        + vec3f(0.32, 0.88, 0.62) * rimTranslucent * 0.28
        + vec3f(0.86, 0.98, 0.92) * spec * 0.26;
  }

  // Exposure + saturation match
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  let sat = clamp(cfg.styleCfg.y, 0.3, 1.8);
  col = mix(vec3f(luma), col, sat) * clamp(cfg.styleCfg.x, 0.4, 2.2);
  return vec4f(max(col, vec3f(0.0)), clamp(alpha, 0.0, 1.0));
}
`;

export async function makeRibbons(device, format = "rgba16float") {
  let allocated = false;
  let enabled = false;
  let needInit = true;
  let lastMode = -1;
  let lastPole = null; // [x of the pole, top of the cloth]

  let paramBuf = null;
  let nodeBuf = null;
  let dummyStrokeBuf = null;
  let sampler = null;

  let initPipe = null;
  let integratePipe = null;
  let solvePipe = null;
  let clothPipe = null;
  let drawPipe = null;

  let initBg = null;
  let integrateBg = null;
  let solveBg = null;
  let clothBg = null;
  let drawBg = null;

  let lastVelView = null;
  let lastSolidView = null;
  let lastStrokeBuf = null;
  let activeMode = 0;

  const paramData = new Float32Array(60);

  function ensureResources() {
    if (allocated) return;
    const mod = device.createShaderModule({ label: "ribbonsShader", code: ribbonsShader });

    initPipe = device.createComputePipeline({
      label: "ribbonsInit",
      layout: "auto",
      compute: { module: mod, entryPoint: "initNodes" }
    });
    integratePipe = device.createComputePipeline({
      label: "ribbonsIntegrate",
      layout: "auto",
      compute: { module: mod, entryPoint: "integrateNodes" }
    });
    solvePipe = device.createComputePipeline({
      label: "ribbonsSolve",
      layout: "auto",
      compute: { module: mod, entryPoint: "solveConstraints" }
    });
    clothPipe = device.createComputePipeline({
      label: "ribbonsCloth",
      layout: "auto",
      compute: { module: mod, entryPoint: "solveCloth" }
    });
    drawPipe = device.createRenderPipeline({
      label: "ribbonsDraw",
      layout: "auto",
      vertex: { module: mod, entryPoint: "vsRibbons" },
      fragment: {
        module: mod,
        entryPoint: "fsRibbons",
        targets: [{
          format,
          blend: {
            color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
            alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" }
          }
        }]
      },
      primitive: { topology: "triangle-list" }
    });

    paramBuf = device.createBuffer({
      label: "ribbonsParams",
      size: 240,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    nodeBuf = device.createBuffer({
      label: "ribbonsNodes",
      size: MAX_NODES * 48,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    });
    dummyStrokeBuf = device.createBuffer({
      label: "ribbonsDummyStrokes",
      size: 64,
      usage: GPUBufferUsage.STORAGE
    });
    sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });

    initBg = device.createBindGroup({
      layout: initPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 5, resource: { buffer: nodeBuf } }
      ]
    });
    drawBg = device.createBindGroup({
      layout: drawPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 6, resource: { buffer: nodeBuf } }
      ]
    });

    allocated = true;
    needInit = true;
  }

  function update(pass, velocityView, solidView, strokesBuffer, strokeCount, config, dt, time, reset, canvas, colors, solidActive) {
    if (!config || !config.ribbonsEnabled) {
      enabled = false;
      return;
    }

    ensureResources();
    enabled = true;

    const mode = Math.max(0, Math.min(2, Math.trunc(config.ribbonsMode ?? 0)));
    activeMode = mode;
    const tunnel = config.tunnel ? 1 : 0;
    const pole = [config.ribbonsX ?? ((tunnel && solidActive) ? 0.42 : 0.24), config.ribbonsY ?? FLAG_TOP];

    if (reset || mode !== lastMode) needInit = true;
    const slide = needInit || mode !== 0 ? [0, 0] : pole.map((v, i) => v - lastPole[i]);
    const slid = Math.hypot(...slide) > 0;
    lastMode = mode;
    lastPole = pole;

    const effStrokes = strokesBuffer || dummyStrokeBuf;
    const effStrokeCount = strokesBuffer ? Math.max(0, Math.min(256, Math.trunc(strokeCount ?? 0))) : 0;

    if (velocityView !== lastVelView || solidView !== lastSolidView || effStrokes !== lastStrokeBuf) {
      integrateBg = device.createBindGroup({
        layout: integratePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 1, resource: velocityView },
          { binding: 2, resource: solidView },
          { binding: 3, resource: sampler },
          { binding: 4, resource: { buffer: effStrokes } },
          { binding: 5, resource: { buffer: nodeBuf } }
        ]
      });
      const solveEntries = [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 2, resource: solidView },
        { binding: 3, resource: sampler },
        { binding: 5, resource: { buffer: nodeBuf } }
      ];
      solveBg = device.createBindGroup({ layout: solvePipe.getBindGroupLayout(0), entries: solveEntries });
      clothBg = device.createBindGroup({ layout: clothPipe.getBindGroupLayout(0), entries: solveEntries });
      lastVelView = velocityView;
      lastSolidView = solidView;
      lastStrokeBuf = effStrokes;
    }

    const nodeCount = mode === 0 ? FLAG_NODES : (mode === 1 ? SILK_NODES : KELP_NODES);
    const aspect = (canvas && canvas.width && canvas.height) ? (canvas.width / canvas.height) : 1.6;
    const sy = Math.min(1, 1.6 / aspect);
    const tunnelShift = tunnel ? (1 - sy) * 0.5 : 0;
    const stiffness = Math.max(0.3, Math.min(2.0, config.ribbonsStiffness ?? 1.0));
    const drag = Math.max(0.2, Math.min(2.0, config.ribbonsDrag ?? 1.0));

    paramData.set([
      Math.max(0, Math.min(1 / 30, dt ?? 0)),
      time ?? 0,
      mode,
      pole[0],

      stiffness,
      drag,
      nodeCount,
      effStrokeCount,

      tunnel,
      solidActive ? 1 : 0,
      config.inflow ?? 70,
      (config.phase ?? 0) / 360,

      aspect,
      tunnelShift,
      config.sunX ?? 0.50,
      config.sunY ?? 0.27,

      config.exposure ?? 1.0,
      config.saturation ?? 1.0,
      config.brushRadius ?? 0.045,
      config.brushForce ?? 1.0
    ], 0);

    if (colors && colors.length >= 32) {
      paramData.set(colors.subarray ? colors.subarray(0, 32) : colors.slice(0, 32), 20);
    } else {
      paramData.set(DEFAULT_PALETTE, 20);
    }
    const held = mode !== 0 && config.held?.key === "ribbonsEnabled" ? config.held : null;
    paramData.set([...(held ? [...held.at, held.index + 1] : [0, 0, 0]), pole[1] - FLAG_TOP, ...slide, dt > 0 && Math.hypot(...slide) < .1 ? .6 : 1, 0], 52);
    device.queue.writeBuffer(paramBuf, 0, paramData);

    const wgNodes = Math.ceil(nodeCount / 64);

    if (needInit) {
      pass.setPipeline(initPipe);
      pass.setBindGroup(0, initBg);
      pass.dispatchWorkgroups(wgNodes);
      needInit = false;
    }

    if ((dt ?? 0) > 0 || slid) {
      pass.setPipeline(integratePipe);
      pass.setBindGroup(0, integrateBg);
      pass.dispatchWorkgroups(wgNodes);
    }
    if ((dt ?? 0) > 0) {
      pass.setPipeline(mode === 0 ? clothPipe : solvePipe);
      pass.setBindGroup(0, mode === 0 ? clothBg : solveBg);
      pass.dispatchWorkgroups(1);
    }
  }

  function draw(pass) {
    if (!enabled || !allocated || !drawBg) return;
    pass.setPipeline(drawPipe);
    pass.setBindGroup(0, drawBg);
    const vertCount = activeMode === 0 ? FLAG_VERTS : (activeMode === 1 ? SILK_VERTS : KELP_VERTS);
    pass.draw(vertCount);
  }

  function isActive() {
    return enabled && allocated;
  }

  // Positions as [x, y] in canvas units: to pick the cloth, and for the tests (distance to its rest lengths).
  async function readNodes() {
    if (!isActive()) return null;
    const count = activeMode === 0 ? FLAG_NODES : (activeMode === 1 ? SILK_NODES : KELP_NODES);
    const raw = await readFloats(device, nodeBuf, count * 48);
    return Array.from({ length: count }, (_, i) => [raw[i * 12], raw[i * 12 + 1]]);
  }

  // What can be picked on the canvas: [x, y, radius], radius in heights of the domain.
  async function readBodies() {
    const nodes = await readNodes();
    if (nodes && activeMode === 0) for (let y = lastPole[1] - .045; y < .97; y += .03) nodes.push([lastPole[0], y]);
    return nodes?.map(([x, y]) => [x, y, .03]) ?? null;
  }
  // The place that a drag moves: the pole and the top of its flag. Ribbons and fronds are held one by one.
  const getPlace = () => activeMode === 0 ? lastPole : null;

  // What a kept instant needs from this engine (see keepState in solver.js).
  const keep = () => isActive() ? { gpu: [nodeBuf], memo: { lastMode, lastPole } } : null;
  function recall(memo) { ({ lastMode, lastPole } = memo); }

  return { update, draw, isActive, readNodes, readBodies, getPlace, keep, recall };
}
