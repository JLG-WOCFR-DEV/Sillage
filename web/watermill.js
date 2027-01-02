// Coupled MLS-MPM Watermill, Sand, Buoyant Luminous Floaters & Studio Smoke (WebGPU / WGSL).
// Two-way momentum transfer between translucent water + granular sand particles,
// a rotating 6-blade rigid waterwheel, and 5 buoyant rigid glowing floaters.
// Exports:
//   - getMediumView() -> rgba16float optical medium (rgb = HDR emission, a = extinction) for radiance.js
//   - getDustView()   -> rgba16float smoke/mist force & density for Sillage's Navier-Stokes fluid
// Strictly lazy-allocated: zero GPU buffers, textures, or pipelines when !config.watermillEnabled.

import { studioLampWGSL } from "./radiance.js";

const GRID_W = 160;
const GRID_H = 100;
const FIELD_W = 320;
const FIELD_H = 200;
const MAX_RIGIDS = 6; // 0 = waterwheel, 1..5 = buoyant luminous floaters

const watermillShader = /* wgsl */ `
struct WmParams {
  // dtSub, time, particleCount, mode (0 = watermill, 1 = atelier smoke & glow)
  sim: vec4f,
  // gravity, flowRate, glowStrength, sandRatio
  phys: vec4f,
  // strokeCount, solidActive, canvasAspect, wheelGlow
  ctrl: vec4f,
  // dx, invDx, gridW, gridH
  grid: vec4f,
}

struct Stroke {
  seg: vec4f,
  force: vec4f,
  style: vec4f,
  tint: vec4f,
}

struct Particle {
  pos: vec2f,
  vel: vec2f,
  c0: vec2f,
  c1: vec2f,
  jp: f32,
  mass: f32,
  kind: f32,
  seed: f32,
}

struct Rigid {
  pos: vec2f,
  vel: vec2f,
  angle: f32,
  omega: f32,
  radius: f32,
  shape: f32,
  col: vec4f,
}

@group(0) @binding(0) var<uniform> cfg: WmParams;
@group(0) @binding(1) var<storage, read_write> particlesRW: array<Particle>;
@group(0) @binding(2) var<storage, read> particlesRO: array<Particle>;
@group(0) @binding(3) var<storage, read_write> gridAtomic: array<atomic<i32>>;
@group(0) @binding(4) var<storage, read_write> gridVelRW: array<vec4f>;
@group(0) @binding(5) var<storage, read> gridVelRO: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> rigidsRW: array<Rigid>;
@group(0) @binding(7) var<storage, read> rigidsRO: array<Rigid>;
@group(0) @binding(8) var<storage, read_write> wheelAccum: array<atomic<i32>>;
@group(0) @binding(9) var<storage, read> strokesBuf: array<Stroke>;
@group(0) @binding(10) var solidTex: texture_2d<f32>;
@group(0) @binding(11) var linSampler: sampler;
@group(0) @binding(12) var fieldSrc: texture_2d<f32>;
@group(0) @binding(13) var fieldDst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(14) var mediumDst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(15) var dustDst: texture_storage_2d<rgba16float, write>;

const DOMAIN: vec2f = vec2f(1.6, 1.0);
const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;
const MASS_SCALE: f32 = 16384.0;
const TORQUE_SCALE: f32 = 32768.0;

// Steps of the whole numbers that carry momentum. Each conversion rounds towards zero: coarse steps brake the water like honey.
const MOM_SCALE: f32 = 262144.0;

// Mass of water in a full cell, so that all the water covers this area of the picture (mill, workshop).
fn fullCell() -> f32 { return cfg.sim.z * (1.0 - cfg.phys.w) * cfg.grid.x * cfg.grid.x / select(0.51, 0.20, cfg.sim.w > 0.5); }

fn hashU32(seedIn: u32) -> f32 {
  var x = seedIn;
  x = (x ^ (x >> 16u)) * 0x7feb352du;
  x = (x ^ (x >> 15u)) * 0x846ca68bu;
  return f32(x ^ (x >> 16u)) / 4294967296.0;
}

fn sdBox(p: vec2f, center: vec2f, halfSize: vec2f) -> f32 {
  let d = abs(p - center) - halfSize;
  return length(max(d, vec2f(0.0))) + min(max(d.x, d.y), 0.0);
}

fn sdSegment(p: vec2f, a: vec2f, b: vec2f, r: f32) -> f32 {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h) - r;
}

fn sdEquilateralTriangle(pIn: vec2f, r: f32) -> f32 {
  let k = 1.7320508;
  var p = pIn;
  p.x = abs(p.x) - r;
  p.y = p.y + r / k;
  if (p.x + k * p.y > 0.0) {
    p = vec2f(p.x - k * p.y, -k * p.x - p.y) * 0.5;
  }
  p.x -= clamp(p.x, -2.0 * r, 0.0);
  return -length(p) * sign(p.y);
}

fn sdStar5(pIn: vec2f, r: f32) -> f32 {
  let a = atan2(pIn.y, pIn.x);
  let rad = length(pIn);
  let wave = 0.72 + 0.28 * cos(5.0 * a);
  return rad - r * wave;
}

// Static studio architecture SDF in domain coordinates [0..1.6] x [0..1.0].
fn staticWallSdf(p: vec2f) -> f32 {
  let mode = u32(cfg.sim.w + 0.5);
  // Subtle frame edges (left, right, floor).
  var d = min(min(p.x - 0.014, 1.586 - p.x), 0.986 - p.y);

  if (mode == 0u) {
    // Upper-left reservoir floor + sluice dam wall (Video 4).
    let shelf = sdBox(p, vec2f(0.32, 0.345), vec2f(0.33, 0.017));
    let dam = sdBox(p, vec2f(0.635, 0.138), vec2f(0.015, 0.143));
    // Lower weir divider holding the main deep pool + right overflow.
    let weir = sdBox(p, vec2f(1.155, 0.855), vec2f(0.016, 0.145));
    d = min(d, min(shelf, min(dam, weir)));
  } else {
    // Atelier mode (Video 1): sloped upper-left chute + lower corner ramps + glowing basin lip.
    let chute = sdSegment(p, vec2f(0.0, 0.13), vec2f(0.49, 0.285), 0.012);
    let leftRamp = sdSegment(p, vec2f(0.0, 0.855), vec2f(0.30, 0.975), 0.013);
    let rightRamp = sdSegment(p, vec2f(1.60, 0.855), vec2f(1.30, 0.975), 0.013);
    d = min(d, min(chute, min(leftRamp, rightRamp)));
  }
  return d;
}

fn staticWallNormal(p: vec2f) -> vec2f {
  let e = 0.0025;
  let gx = staticWallSdf(p + vec2f(e, 0.0)) - staticWallSdf(p - vec2f(e, 0.0));
  let gy = staticWallSdf(p + vec2f(0.0, e)) - staticWallSdf(p - vec2f(0.0, e));
  let len = length(vec2f(gx, gy));
  return select(vec2f(0.0, -1.0), vec2f(gx, gy) / len, len > 1e-6);
}

// 6-blade rotating waterwheel SDF.
fn wheelSdf(p: vec2f, w: Rigid) -> f32 {
  let rel = p - w.pos;
  let rLen = length(rel);
  if (rLen > w.radius + 0.05) { return rLen - w.radius; }
  let ca = cos(-w.angle);
  let sa = sin(-w.angle);
  let q = vec2f(ca * rel.x - sa * rel.y, sa * rel.x + ca * rel.y);

  var d = rLen - w.radius * 0.22; // central hub
  let seg = TAU / 6.0;
  let a = atan2(q.y, q.x);
  let sector = round(a / seg) * seg;
  let cs = cos(-sector);
  let ss = sin(-sector);
  let b = vec2f(cs * q.x - ss * q.y, ss * q.x + cs * q.y);
  // Tapered paddle from hub out to radius.
  let t = clamp(b.x / max(w.radius, 0.01), 0.0, 1.0);
  let bladeHalf = mix(0.014, 0.010, t);
  let blade = sdSegment(b, vec2f(0.0, 0.0), vec2f(w.radius, 0.0), bladeHalf);
  d = min(d, blade);
  return d;
}

fn wheelNormal(p: vec2f, w: Rigid) -> vec2f {
  let e = 0.002;
  let gx = wheelSdf(p + vec2f(e, 0.0), w) - wheelSdf(p - vec2f(e, 0.0), w);
  let gy = wheelSdf(p + vec2f(0.0, e), w) - wheelSdf(p - vec2f(0.0, e), w);
  let len = length(vec2f(gx, gy));
  return select(vec2f(0.0, -1.0), vec2f(gx, gy) / len, len > 1e-6);
}

// Rigid floater SDF by shape id (1 = circle, 2 = triangle, 3 = rounded box, 4 = star, 5 = ring).
fn floaterSdf(p: vec2f, f: Rigid) -> f32 {
  let rel = p - f.pos;
  if (length(rel) > f.radius * 2.2) { return length(rel) - f.radius; }
  let ca = cos(-f.angle);
  let sa = sin(-f.angle);
  let q = vec2f(ca * rel.x - sa * rel.y, sa * rel.x + ca * rel.y);
  let s = u32(f.shape + 0.5);
  if (s == 1u) { return length(q) - f.radius; }
  if (s == 2u) { return sdEquilateralTriangle(q, f.radius * 0.92) - 0.003; }
  if (s == 3u) { return sdBox(q, vec2f(0.0), vec2f(f.radius * 0.78)) - 0.004; }
  if (s == 4u) { return sdStar5(q, f.radius * 1.05); }
  // s == 5u: ring
  return abs(length(q) - f.radius * 0.76) - f.radius * 0.28;
}

fn samplePaintedSolid(p: vec2f) -> vec4f {
  if (cfg.ctrl.y < 0.5) { return vec4f(0.0, 1.0, 0.0, 1.0); }
  let uv = clamp(p / DOMAIN, vec2f(0.0), vec2f(1.0));
  return textureSampleLevel(solidTex, linSampler, uv, 0.0);
}

// Seed all rigids (0 = waterwheel, 1..5 = buoyant luminous floaters).
@compute @workgroup_size(1)
fn seedRigids() {
  let mode = u32(cfg.sim.w + 0.5);
  // 0: 6-blade waterwheel
  if (mode == 0u) {
    rigidsRW[0] = Rigid(
      vec2f(0.84, 0.51), vec2f(0.0), 0.2, 0.35, 0.195, 0.0,
      vec4f(0.36, 0.50, 0.25, 1.0)
    );
    // 5 luminous floaters resting right on the pool surface (Video 4).
    rigidsRW[1] = Rigid(vec2f(0.24, 0.71), vec2f(0.0), 0.15, 0.0, 0.025, 1.0, vec4f(0.95, 0.42, 0.68, 1.0));
    rigidsRW[2] = Rigid(vec2f(0.42, 0.70), vec2f(0.0), -0.3, 0.0, 0.027, 2.0, vec4f(0.98, 0.80, 0.32, 1.0));
    rigidsRW[3] = Rigid(vec2f(0.58, 0.71), vec2f(0.0), 0.78, 0.0, 0.024, 3.0, vec4f(0.32, 0.85, 0.98, 1.0));
    rigidsRW[4] = Rigid(vec2f(0.76, 0.70), vec2f(0.0), 0.40, 0.0, 0.027, 4.0, vec4f(0.98, 0.52, 0.28, 1.0));
    rigidsRW[5] = Rigid(vec2f(0.96, 0.71), vec2f(0.0), 0.00, 0.0, 0.026, 5.0, vec4f(0.36, 0.92, 0.58, 1.0));
  } else {
    // Mode 1: a wheel of glowing tubes, and no floater.
    rigidsRW[0] = Rigid(
      vec2f(0.80, 0.48), vec2f(0.0), 0.25, 0.55, 0.205, 0.0,
      vec4f(0.96, 0.86, 0.68, 1.0)
    );
    for (var i = 1u; i < ${MAX_RIGIDS}u; i++) { rigidsRW[i] = Rigid(vec2f(-1.0), vec2f(0.0), 0.0, 0.0, 0.0, 0.0, vec4f(0.0)); }
  }
}

// Seed MLS-MPM particles (water + heavy sand in mode 0; luminous fluid + glowing grains in mode 1).
@compute @workgroup_size(128)
fn seedParticles(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let n = u32(cfg.sim.z);
  if (i >= n) { return; }

  let mode = u32(cfg.sim.w + 0.5);
  let sandRatio = clamp(cfg.phys.w, 0.0, 0.5);
  let u1 = hashU32(i * 3u + 17u);
  let u2 = hashU32(i * 3u + 29u);
  let u3 = hashU32(i * 3u + 43u);
  let sandCount = u32(f32(n) * sandRatio);
  let isSand = i < sandCount;

  var pos = vec2f(0.5, 0.5);
  var vel = vec2f(0.0);

  if (mode == 0u) {
    if (isSand) {
      // Granular sand bed resting along the bottom of the main pool.
      pos = vec2f(0.05 + u1 * 1.06, 0.885 + u2 * 0.09);
    } else {
      let waterIdx = i - sandCount;
      let waterN = max(n - sandCount, 1u);
      let frac = f32(waterIdx) / f32(waterN);
      if (frac < 0.31) {
        // Upper-left reservoir water ready to pour through the sluice.
        pos = vec2f(0.03 + u1 * 0.58, 0.055 + u2 * 0.265);
        vel = vec2f(0.0);
      } else if (frac < 0.33) {
        // Active initial waterfall arc right onto the wheel paddles.
        let t = u1;
        pos = vec2f(0.64 + t * 0.22 + (u2 - 0.5) * 0.025, 0.28 + t * t * 0.16 + (u3 - 0.5) * 0.025);
        vel = vec2f(0.45, 0.25 * t);
      } else {
        // Deep lower basin water (plus a shallow pool in the right overflow).
        if (u3 < 0.885) {
          pos = vec2f(0.03 + u1 * 1.10, 0.615 + u2 * 0.27);
        } else {
          pos = vec2f(1.18 + u1 * 0.38, 0.89 + u2 * 0.085);
        }
      }
    }
  } else {
    // Mode 1: a stream on the chute, a pool, and a bed of embers under it.
    if (isSand) {
      pos = vec2f(0.36 + u1 * 0.88, 0.935 + u2 * 0.042);
    } else {
      let waterIdx = i - sandCount;
      let waterN = max(n - sandCount, 1u);
      let frac = f32(waterIdx) / f32(waterN);
      if (frac < 0.07) {
        let t = u1;
        let rx = mix(0.03, 0.48, t);
        let ry = mix(0.11, 0.255, t) - u2 * 0.028;
        pos = vec2f(rx, ry);
        vel = vec2f(0.52, 0.16);
      } else {
        pos = vec2f(0.30 + u1 * 1.00, 0.74 + u2 * 0.19);
      }
    }
  }

  let mass = select(1.0, 2.05, isSand);
  particlesRW[i] = Particle(pos, vel, vec2f(0.0), vec2f(0.0), 1.0, mass, select(0.0, 1.0, isSand), u3);
}

@compute @workgroup_size(256)
fn clearGrid(@builtin(global_invocation_id) id: vec3u) {
  let total = u32(cfg.grid.z) * u32(cfg.grid.w) * 4u;
  if (id.x >= total) { return; }
  atomicStore(&gridAtomic[id.x], 0);
  if (id.x < 4u) {
    atomicStore(&wheelAccum[id.x], 0);
  }
}

fn splineWeights(fx: f32) -> vec3f {
  let a = 1.5 - fx;
  let b = fx - 1.0;
  let c = fx - 0.5;
  return vec3f(0.5 * a * a, 0.75 - b * b, 0.5 * c * c);
}

// MLS-MPM P2G: water (Tait EOS) + heavy granular sand (pressure + viscous shear).
@compute @workgroup_size(128)
fn p2g(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(cfg.sim.z)) { return; }

  let p = particlesRO[i];
  let dx = cfg.grid.x;
  let invDx = cfg.grid.y;
  let dt = cfg.sim.x;
  let gw = i32(cfg.grid.z);
  let gh = i32(cfg.grid.w);

  let isSand = p.kind > 0.5;
  let mass = p.mass;
  // Constitutive stress: weakly compressible liquid (Tait EOS) or dense frictional sand.
  let vol = select(1.0, 0.92, isSand);
  let bulk = select(0.8, 0.85, isSand);
  let jClamped = clamp(p.jp, 0.52, 1.45);
  let pressure = max(0.0, bulk * (pow(1.0 / jClamped, 3.0) - 1.0));
  let visc = select(0.00055, 0.0038, isSand);

  let sym0 = vec2f(p.c0.x, 0.5 * (p.c0.y + p.c1.x));
  let sym1 = vec2f(sym0.y, p.c1.y);
  let s0 = vec2f(-pressure, 0.0) + 2.0 * visc * sym0;
  let s1 = vec2f(0.0, -pressure) + 2.0 * visc * sym1;

  let stressScale = -dt * 4.0 * invDx * invDx * vol;
  let aff0 = s0 * stressScale + mass * p.c0;
  let aff1 = s1 * stressScale + mass * p.c1;

  let xg = p.pos * invDx;
  let baseNode = vec2i(floor(xg - 0.5));
  let fx = xg - vec2f(baseNode);
  let wx = splineWeights(fx.x);
  let wy = splineWeights(fx.y);

  for (var oy = 0; oy < 3; oy++) {
    let ny = baseNode.y + oy;
    if (ny < 0 || ny >= gh) { continue; }
    for (var ox = 0; ox < 3; ox++) {
      let nx = baseNode.x + ox;
      if (nx < 0 || nx >= gw) { continue; }
      let w = wx[ox] * wy[oy];
      let dpos = (vec2f(f32(ox), f32(oy)) - fx) * dx;
      let mom = w * (mass * p.vel + vec2f(dot(aff0, dpos), dot(aff1, dpos)));
      let wMass = w * mass;
      let idx = (ny * gw + nx) * 4;
      atomicAdd(&gridAtomic[idx], i32(clamp(mom.x * MOM_SCALE, -1048576.0, 1048576.0)));
      atomicAdd(&gridAtomic[idx + 1], i32(clamp(mom.y * MOM_SCALE, -1048576.0, 1048576.0)));
      if (isSand) {
        atomicAdd(&gridAtomic[idx + 3], i32(clamp(wMass * MASS_SCALE, 0.0, 1048576.0)));
      } else {
        atomicAdd(&gridAtomic[idx + 2], i32(clamp(wMass * MASS_SCALE, 0.0, 1048576.0)));
      }
    }
  }
}

// Grid update: gravity, user strokes, static wall SDF, two-way waterwheel impulse + torque, floater push.
@compute @workgroup_size(8, 8)
fn updateGrid(@builtin(global_invocation_id) id: vec3u) {
  let gw = u32(cfg.grid.z);
  let gh = u32(cfg.grid.w);
  if (id.x >= gw || id.y >= gh) { return; }

  let idx = (id.y * gw + id.x) * 4u;
  let wMass = f32(atomicLoad(&gridAtomic[idx + 2u])) / MASS_SCALE;
  let sMass = f32(atomicLoad(&gridAtomic[idx + 3u])) / MASS_SCALE;
  let mass = wMass + sMass;
  if (mass < 1e-6) {
    gridVelRW[id.y * gw + id.x] = vec4f(0.0);
    return;
  }

  let dt = cfg.sim.x;
  let dx = cfg.grid.x;
  let p = (vec2f(id.xy) + 0.5) * dx;
  var v = vec2f(
    f32(atomicLoad(&gridAtomic[idx])) / MOM_SCALE,
    f32(atomicLoad(&gridAtomic[idx + 1u])) / MOM_SCALE
  ) / mass;

  // Gravity (heavier pull on sand bed keeps it settled under water).
  let sandShare = sMass / mass;
  v.y += dt * cfg.phys.x * mix(1.15, 1.45, sandShare);

  // Subtle reservoir/chute push to sustain crisp outflow.
  let mode = u32(cfg.sim.w + 0.5);
  let flow = cfg.phys.y;
  if (mode == 0u) {
    // The gate lets out a little less than the pipe brings: the reservoir stays full.
    if (p.x > 0.50 && p.x < 0.66 && p.y > 0.26 && p.y < 0.34) {
      v.x += dt * flow;
    }
  } else {
    if (p.x < 0.52 && p.y < 0.31) {
      v += dt * vec2f(1.35, 0.35) * flow;
    }
  }

  // Interactive mouse brush strokes stir water and sand.
  let sCount = u32(cfg.ctrl.x);
  for (var si = 0u; si < sCount; si++) {
    let st = strokesBuf[si];
    let a = st.seg.xy * DOMAIN;
    let b = st.seg.zw * DOMAIN;
    let pa = p - a;
    let ba = b - a;
    let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
    let dist = length(pa - ba * h);
    let rad = max(st.style.x * 1.5, 0.045);
    if (dist < rad) {
      let fall = exp(-(dist * dist) / max(0.35 * rad * rad, 1e-5));
      v += st.force.xy * DOMAIN * fall * dt * 22.0;
    }
  }

  // Two-way coupling with the rotating 6-blade waterwheel (rigidsRO[0]).
  let wheel = rigidsRO[0];
  let dw = wheelSdf(p, wheel);
  if (dw < dx * 1.35) {
    let n = wheelNormal(p, wheel);
    let rVec = p - wheel.pos;
    // Tangential velocity of the rotating paddle at point p.
    let vWheel = vec2f(-wheel.omega * rVec.y, wheel.omega * rVec.x);
    let vRel = v - vWheel;
    let vn = dot(vRel, n);
    if (vn < 0.0 || dw < 0.0) {
      let push = select(vn, min(vn, -0.08), dw < 0.0);
      let vNew = v - n * push - (vRel - n * vn) * 0.22;
      let impulse = (v - vNew) * mass;
      // Reaction torque tau = r x impulse (2D scalar cross product).
      let torque = rVec.x * impulse.y - rVec.y * impulse.x;
      atomicAdd(&wheelAccum[0], i32(clamp(torque * TORQUE_SCALE, -1048576.0, 1048576.0)));
      // Splash energy for Mode 1 smoke generation.
      let hitEnergy = length(impulse) * 2048.0;
      atomicAdd(&wheelAccum[1], i32(clamp(hitEnergy, 0.0, 65536.0)));
      v = vNew;
    }
  }

  // Gentle two-way coupling with buoyant floaters (rigidsRO[1..5]).
  for (var fi = 1u; fi < ${MAX_RIGIDS}u; fi++) {
    let fl = rigidsRO[fi];
    if (fl.radius < 0.002) { continue; }
    let df = floaterSdf(p, fl);
    if (df < dx * 1.1) {
      let rel = p - fl.pos;
      let len = max(length(rel), 1e-4);
      let n = rel / len;
      let vRel = v - fl.vel;
      let vn = dot(vRel, n);
      if (vn < 0.0) {
        v -= n * vn * 0.7;
      }
      v = mix(v, fl.vel, 0.10);
    }
  }

  // Static studio walls & painted Sillage obstacles.
  let dWall = staticWallSdf(p);
  if (dWall < dx * 1.2) {
    let n = staticWallNormal(p);
    let vn = dot(v, n);
    if (vn < 0.0) {
      v -= n * vn;
    }
    // Sand has higher wall friction than water.
    let fric = mix(0.08, 0.55, sandShare);
    v -= (v - n * dot(v, n)) * fric;
    if (dWall < 0.0) { v += n * 0.12; }
  }

  let painted = samplePaintedSolid(p);
  if (cfg.ctrl.y > 0.5 && painted.g <= 0.02) {
    let n = select(vec2f(0.0, -1.0), normalize(painted.ba), length(painted.ba) > 1e-4);
    let vn = dot(v, n);
    if (vn < 0.0) { v -= n * vn; }
    v *= 0.82;
  }

  // Sand bed internal Coulomb-like friction damping when slow.
  if (sandShare > 0.55) {
    let spd = length(v);
    if (spd < 0.22) {
      v *= max(0.0, 1.0 - dt * 6.5 * sandShare);
    }
    v *= max(0.0, 1.0 - 0.06 / max(length(v), 1e-4)); // the bed lies still until something pushes hard
  }

  // Clamp velocity for CFL stability.
  let spd = length(v);
  if (spd > 2.4) { v *= 2.4 / spd; }

  gridVelRW[id.y * gw + id.x] = vec4f(v, wMass, sMass);
}

// MLS-MPM G2P + continuous reservoir recirculation so the waterfall runs smoothly forever.
@compute @workgroup_size(128)
fn g2p(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(cfg.sim.z)) { return; }

  var p = particlesRW[i];
  let dx = cfg.grid.x;
  let invDx = cfg.grid.y;
  let dt = cfg.sim.x;
  let gw = i32(cfg.grid.z);
  let gh = i32(cfg.grid.w);
  let mode = u32(cfg.sim.w + 0.5);

  let xg = p.pos * invDx;
  let baseNode = vec2i(floor(xg - 0.5));
  let fx = xg - vec2f(baseNode);
  let wx = splineWeights(fx.x);
  let wy = splineWeights(fx.y);

  var newV = vec2f(0.0);
  var c0 = vec2f(0.0);
  var c1 = vec2f(0.0);
  var around = 0.0;

  for (var oy = 0; oy < 3; oy++) {
    let ny = clamp(baseNode.y + oy, 0, gh - 1);
    for (var ox = 0; ox < 3; ox++) {
      let nx = clamp(baseNode.x + ox, 0, gw - 1);
      let w = wx[ox] * wy[oy];
      let node = gridVelRO[ny * gw + nx];
      let gv = node.xy;
      around += w * (node.z + node.w);
      let dpos = (vec2f(f32(ox), f32(oy)) - fx) * dx;
      newV += w * gv;
      let sc = 4.0 * w * invDx * invDx;
      c0 += sc * gv.x * dpos;
      c1 += sc * gv.y * dpos;
    }
  }

  p.vel = newV;
  p.c0 = c0;
  p.c1 = c1;
  p.pos += dt * newV;

  let divV = c0.x + c1.y;
  p.jp = clamp(p.jp * (1.0 + dt * divV), 0.52, 1.45);
  // Gentle density relaxation avoids permanent clumping.
  p.jp = mix(p.jp, 1.0, dt * 1.4);
  // For water the crowding itself is measured: it keeps its volume and its jets stay thin.
  if (p.kind < 0.5) { p.jp = clamp(fullCell() / max(around, 1e-3), 0.52, 1.45); }

  // Push particles cleanly outside static walls and rotating wheel paddles.
  let dWall = staticWallSdf(p.pos);
  if (dWall < 0.005) {
    let n = staticWallNormal(p.pos);
    p.pos += n * (0.006 - dWall);
    let vn = dot(p.vel, n);
    if (vn < 0.0) { p.vel -= n * vn * 1.1; }
  }

  let wheel = rigidsRO[0];
  let dw = wheelSdf(p.pos, wheel);
  if (dw < 0.004) {
    let n = wheelNormal(p.pos, wheel);
    let rVec = p.pos - wheel.pos;
    let vWheel = vec2f(-wheel.omega * rVec.y, wheel.omega * rVec.x);
    p.pos += n * (0.005 - dw);
    let vn = dot(p.vel - vWheel, n);
    if (vn < 0.0) { p.vel -= n * vn * 1.05; }
  }

  // Smooth recirculation pump for water (kind == 0) so the stream flows continuously.
  if (p.kind < 0.5 && cfg.phys.y > 0.05) {
    let rnd = hashU32(i ^ u32(cfg.sim.y * 120.0));
    if (mode == 0u) {
      // Water that spills over the weir comes back through a pipe at the top of the reservoir. Nothing else leaves the
      // pool, so that it stays full up to the weir.
      if (p.pos.x > 1.18 && p.pos.y > 0.90 && rnd < 0.012 * cfg.phys.y) {
        let u1 = hashU32(i * 7u + u32(cfg.sim.y * 60.0));
        let u2 = hashU32(i * 11u + u32(cfg.sim.y * 60.0));
        p.pos = vec2f(0.02 + u1 * 0.05, 0.055 + u2 * 0.05);
        p.vel = vec2f(0.85, 0.0);
        p.c0 = vec2f(0.0);
        p.c1 = vec2f(0.0);
        p.jp = 1.0;
      }
    } else {
      // Workshop: a pump takes water from the bottom of the pool to the chute.
      let recycleEdge = p.pos.y > 0.86 && rnd < 0.0016 * cfg.phys.y;
      if (recycleEdge) {
        let u1 = hashU32(i * 7u + u32(cfg.sim.y * 60.0));
        let u2 = hashU32(i * 11u + u32(cfg.sim.y * 60.0));
        p.pos = vec2f(0.03 + u1 * 0.10, 0.07 + u2 * 0.045);
        p.vel = vec2f(0.55 * cfg.phys.y, 0.16 * cfg.phys.y);
        p.c0 = vec2f(0.0);
        p.c1 = vec2f(0.0);
        p.jp = 1.0;
      }
    }
  }

  p.pos = clamp(p.pos, vec2f(0.018, 0.018), DOMAIN - vec2f(0.018, 0.018));
  particlesRW[i] = p;
}

fn sampleGridAt(pos: vec2f) -> vec4f {
  let gw = i32(cfg.grid.z);
  let gh = i32(cfg.grid.w);
  let gx = clamp(i32(pos.x * cfg.grid.y), 0, gw - 1);
  let gy = clamp(i32(pos.y * cfg.grid.y), 0, gh - 1);
  return gridVelRO[gy * gw + gx];
}

// Integrate waterwheel rotation & 5 buoyant luminous floaters (Archimedes + drag + collisions + mouse).
@compute @workgroup_size(1)
fn stepRigids() {
  let dt = cfg.sim.x;
  let mode = u32(cfg.sim.w + 0.5);
  let sCount = u32(cfg.ctrl.x);

  // --- 0: Waterwheel 1-DOF rigid rotation ---
  var wheel = rigidsRW[0];
  let torque = f32(atomicLoad(&wheelAccum[0])) / TORQUE_SCALE;
  // The wheel weighs as much as the water around it: it turns evenly.
  let inertia = fullCell() * 2.5;
  // Convert momentum impulse torque over dt into angular acceleration.
  let dOmega = clamp(torque / max(inertia, 1e-4), -3.5, 3.5);
  wheel.omega += dOmega * 0.55;

  // Mouse drag near the wheel lets the user spin it directly.
  for (var si = 0u; si < sCount; si++) {
    let st = strokesBuf[si];
    let pMid = 0.5 * (st.seg.xy + st.seg.zw) * DOMAIN;
    let rel = pMid - wheel.pos;
    let dist = length(rel);
    if (dist > 0.02 && dist < wheel.radius * 1.25) {
      let f = st.force.xy * DOMAIN;
      let userTau = rel.x * f.y - rel.y * f.x;
      wheel.omega += userTau * dt * 28.0;
    }
  }

  // Smooth bearing damping & angular speed limit.
  wheel.omega *= exp(-dt * 0.55);
  wheel.omega = clamp(wheel.omega, -5.5, 5.5);
  wheel.angle += wheel.omega * dt;
  if (wheel.angle > TAU) { wheel.angle -= TAU; }
  if (wheel.angle < -TAU) { wheel.angle += TAU; }
  rigidsRW[0] = wheel;

  // --- 1..5: Buoyant luminous floaters ---
  for (var i = 1u; i < ${MAX_RIGIDS}u; i++) {
    var f = rigidsRW[i];
    if (f.radius < 0.002) { continue; }
    // Sample water & sand mass and velocity at 4 points just outside the floater (it holds no water inside) for Archimedes buoyancy.
    let r = f.radius;
    let gT = sampleGridAt(f.pos + vec2f(0.0, -r * 1.5));
    let gB = sampleGridAt(f.pos + vec2f(0.0,  r * 1.5));
    let gL = sampleGridAt(f.pos + vec2f(-r * 1.5, 0.0));
    let gR = sampleGridAt(f.pos + vec2f( r * 1.5, 0.0));

    let waterSum = gT.z + gB.z + gL.z + gR.z;
    let sandSum = gT.w + gB.w + gL.w + gR.w;
    let totalMass = waterSum + sandSum;
    let avgVel = (gT.xy + gB.xy + gL.xy + gR.xy) * 0.25;

    // Gravity + buoyancy (body density ~ 0.62 of water so floaters bob calmly on the surface).
    let gAcc = cfg.phys.x * 0.95;
    let share = 0.25 / fullCell();
    let submerge = clamp(waterSum * share * 1.1, 0.0, 1.02);
    let buoyAcc = submerge * gAcc * 1.48;
    // Sand supports the floater gently from below.
    let sandLift = clamp(sandSum * share, 0.0, 1.0) * gAcc * 1.25;
    f.vel.y += dt * (gAcc - buoyAcc - sandLift);

    // Hydrodynamic drag & curl torque from surrounding water.
    let wet = totalMass * share;
    if (wet > 0.05) {
      let drag = clamp(wet, 0.0, 1.0);
      f.vel += (avgVel * 0.65 - f.vel) * min(1.0, dt * 6.5 * drag);
      f.vel.y *= exp(-dt * 3.8 * drag);
      let curlApprox = ((gR.y - gL.y) - (gB.x - gT.x)) / max(1.5 * r, 0.02);
      f.omega += (curlApprox * 0.30 - f.omega) * min(1.0, dt * 4.5 * drag);
    } else {
      f.vel *= exp(-dt * 0.55);
      f.omega *= exp(-dt * 1.2);
    }

    // Mouse grab / toss on floaters.
    for (var si = 0u; si < sCount; si++) {
      let st = strokesBuf[si];
      let bPos = st.seg.zw * DOMAIN;
      let dist = length(f.pos - bPos);
      if (dist < r * 4.0) {
        let fall = exp(-(dist * dist) / max(3.5 * r * r, 1e-4));
        f.vel += st.force.xy * DOMAIN * fall * dt * 32.0;
        f.omega += (st.force.x - st.force.y) * fall * dt * 16.0;
      }
    }

    let spd = length(f.vel);
    if (spd > 1.8) { f.vel *= 1.8 / spd; }
    f.pos += f.vel * dt;
    f.angle += f.omega * dt;

    // Collide with static walls & weir.
    let dWall = staticWallSdf(f.pos);
    if (dWall < r) {
      let n = staticWallNormal(f.pos);
      f.pos += n * (r - dWall);
      let vn = dot(f.vel, n);
      if (vn < 0.0) { f.vel -= n * vn * 1.35; }
      f.vel -= (f.vel - n * dot(f.vel, n)) * 0.18;
    }

    // Collide with rotating wheel.
    let dWh = wheelSdf(f.pos, wheel);
    if (dWh < r) {
      let n = wheelNormal(f.pos, wheel);
      let rVec = f.pos - wheel.pos;
      let vWheel = vec2f(-wheel.omega * rVec.y, wheel.omega * rVec.x);
      f.pos += n * (r - dWh);
      let vn = dot(f.vel - vWheel, n);
      if (vn < 0.0) { f.vel -= n * vn * 1.4; }
    }

    // Keep floaters in the lower pool & splash zone (prevent trapping under the upper shelf).
    let minX = select(0.05, 0.28, mode == 1u);
    let maxX = select(1.11, 1.32, mode == 1u);
    let minY = select(0.42, 0.40, mode == 1u);
    if (f.pos.x < minX) { f.pos.x = minX; f.vel.x = abs(f.vel.x) * 0.5; }
    if (f.pos.x > maxX) { f.pos.x = maxX; f.vel.x = -abs(f.vel.x) * 0.5; }
    if (f.pos.y < minY) { f.pos.y = minY; f.vel.y = abs(f.vel.y) * 0.3; }
    if (f.pos.y > 0.96 - r) { f.pos.y = 0.96 - r; f.vel.y = -abs(f.vel.y) * 0.35; }

    rigidsRW[i] = f;
  }

  // Pairwise elastic collisions between the 5 floaters.
  for (var i = 1u; i < ${MAX_RIGIDS}u; i++) {
    if (rigidsRW[i].radius < 0.002) { continue; }
    for (var j = i + 1u; j < ${MAX_RIGIDS}u; j++) {
      if (rigidsRW[j].radius < 0.002) { continue; }
      var a = rigidsRW[i];
      var b = rigidsRW[j];
      let dVec = b.pos - a.pos;
      let dist = length(dVec);
      let minD = a.radius + b.radius + 0.004;
      if (dist > 1e-5 && dist < minD) {
        let n = dVec / dist;
        let overlap = 0.5 * (minD - dist);
        a.pos -= n * overlap;
        b.pos += n * overlap;
        let vn = dot(b.vel - a.vel, n);
        if (vn < 0.0) {
          let imp = n * vn * 0.65;
          a.vel += imp;
          b.vel -= imp;
        }
        rigidsRW[i] = a;
        rigidsRW[j] = b;
      }
    }
  }
}

fn sampleGridBilinear(p: vec2f) -> vec4f {
  let gw = i32(cfg.grid.z);
  let gh = i32(cfg.grid.w);
  let gf = p * cfg.grid.y - 0.5;
  let g0 = vec2i(floor(gf));
  let fr = fract(gf);
  let c00 = gridVelRO[clamp(g0.y, 0, gh - 1) * gw + clamp(g0.x, 0, gw - 1)];
  let c10 = gridVelRO[clamp(g0.y, 0, gh - 1) * gw + clamp(g0.x + 1, 0, gw - 1)];
  let c01 = gridVelRO[clamp(g0.y + 1, 0, gh - 1) * gw + clamp(g0.x, 0, gw - 1)];
  let c11 = gridVelRO[clamp(g0.y + 1, 0, gh - 1) * gw + clamp(g0.x + 1, 0, gw - 1)];
  return mix(mix(c00, c10, fr.x), mix(c01, c11, fr.x), fr.y);
}

// Build smooth 320x200 density/speed field from MPM grid + build GI optical medium & smoke injection.
@compute @workgroup_size(8, 8)
fn buildFields(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= ${FIELD_W}u || id.y >= ${FIELD_H}u) { return; }

  let uv = (vec2f(id.xy) + 0.5) / vec2f(${FIELD_W}.0, ${FIELD_H}.0);
  let p = uv * DOMAIN;
  let mode = u32(cfg.sim.w + 0.5);

  // Continuous 5-tap bilinear-smoothed sample eliminates both grid stair-stepping and speckles!
  let o = cfg.grid.x * 0.55;
  let cell = sampleGridBilinear(p) * 0.44
    + (sampleGridBilinear(p + vec2f(o, 0.0)) + sampleGridBilinear(p - vec2f(o, 0.0))
     + sampleGridBilinear(p + vec2f(0.0, o)) + sampleGridBilinear(p - vec2f(0.0, o))) * 0.14;

  let full = 1.0 / fullCell();
  let water = cell.z * full;
  let sand = cell.w * full;
  let spd = length(cell.xy);
  textureStore(fieldDst, id.xy, vec4f(water, sand, cell.xy));

  // Build optical medium for radiance.js: rgb = linear HDR emission, a = extinction sigma.
  var emit = vec3f(0.0);
  var sigma = 0.0;
  let glowGain = cfg.phys.z;

  // Translucent water absorbs gently (lets underwater glowing floaters shine through!).
  let wCov = smoothstep(0.16, 0.85, water);
  if (wCov > 0.01) {
    sigma += wCov * select(0.018, 0.016, mode == 1u);
  }

  // Dense sand bed blocks light strongly (warm glowing embers in Mode 1 basin).
  let sCov = smoothstep(0.26, 1.25, sand);
  if (sCov > 0.01) {
    sigma += sCov * 3.8;
    if (mode == 1u) {
      emit += vec3f(1.7, 0.42, 0.06) * sCov * 0.55 * glowGain;
    }
  }

  // Static walls cast crisp dark shadows.
  let dWall = staticWallSdf(p);
  if (dWall < 0.003) {
    sigma = max(sigma, 9.0);
  }

  // Rotating 6-blade wheel casts crisp shadows (and glows warm incandescent ivory in Mode 1).
  let wheel = rigidsRO[0];
  let dWh = wheelSdf(p, wheel);
  if (dWh < 0.003) {
    sigma = max(sigma, 8.5);
    let wg = cfg.ctrl.w;
    if (wg > 0.01) {
      let pulse = 0.90 + 0.10 * sin(cfg.sim.y * 2.2) + 0.12 * min(abs(wheel.omega), 2.5);
      let tube = select(1.0, smoothstep(0.30, 0.36, length(p - wheel.pos) / wheel.radius), mode == 1u); // the hub of the workshop's wheel is dark metal
      emit += select(vec3f(2.65, 2.00, 1.15), vec3f(4.2, 1.75, 0.50), mode == 1u) * wg * glowGain * pulse * tube;
    }
  }

  // Buoyant luminous floaters emit vivid colored light into water & air (Video 4).
  for (var i = 1u; i < ${MAX_RIGIDS}u; i++) {
    let fl = rigidsRO[i];
    if (fl.radius < 0.002) { continue; }
    let df = floaterSdf(p, fl);
    if (df < 0.005) {
      let edge = 1.0 - smoothstep(-0.003, 0.005, df);
      sigma = max(sigma, 7.0 * edge);
      if (fl.col.a > 0.1) {
        emit += fl.col.rgb * (2.9 * glowGain * edge);
      }
    }
  }

  textureStore(mediumDst, id.xy, vec4f(emit, sigma));

  // Mode 1 (Atelier): inject rich swirling mist/smoke into Sillage's volumetric smoke solver!
  var dust = vec4f(0.0);
  if (mode == 1u) {
    let whDist = length(p - wheel.pos);
    // Steam rises where the water touches the hot tubes, and from patches of the pool's surface above the embers.
    let wheelPlume = smoothstep(0.05, 0.004, dWh) * smoothstep(0.02, 0.5, water);
    let patches = smoothstep(0.55, 0.95, sin(p.x * 9.0 + cfg.sim.y * 0.35) * 0.5 + sin(p.x * 23.0 - cfg.sim.y * 0.6) * 0.3 + 0.35);
    let basinPlume = smoothstep(0.02, 0.25, water) * smoothstep(0.75, 0.35, water) * smoothstep(0.66, 0.74, p.y) * patches * step(0.01, staticWallSdf(p)) * step(p.y, 0.90);
    let mist = clamp(wheelPlume * 0.012 + basinPlume * 0.010, 0.0, 0.035);
    let rel = p - wheel.pos;
    let swirl = select(vec2f(0.0), vec2f(-wheel.omega * rel.y, wheel.omega * rel.x) * 2.2 * smoothstep(0.42, 0.08, whDist), whDist < 0.42);
    let turb = vec2f(sin(p.y * 12.0 + cfg.sim.y * 1.7), -0.45) * mist * 14.0;
    let push = swirl + cell.xy * 0.35 + turb;
    dust = vec4f(push, mist, 0.0);
  }
  textureStore(dustDst, id.xy, dust);
}

struct VertexOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
}

@vertex
fn vsFull(@builtin(vertex_index) idx: u32) -> VertexOut {
  var out: VertexOut;
  let x = f32((idx << 1u) & 2u);
  let y = f32(idx & 2u);
  out.pos = vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
  out.uv = vec2f(x, y);
  return out;
}

// High-craft 2.5D studio rendering of water, sand, bevelled walls, rotating wheel, and luminous floaters.
@fragment
fn fsDraw(in: VertexOut) -> @location(0) vec4f {
  let uv = in.uv;
  let p = uv * DOMAIN;
  let mode = u32(cfg.sim.w + 0.5);
  let texel = vec2f(1.0 / ${FIELD_W}.0, 1.0 / ${FIELD_H}.0);

  let fC = textureSampleLevel(fieldSrc, linSampler, uv, 0.0);
  let fR = textureSampleLevel(fieldSrc, linSampler, uv + vec2f(texel.x, 0.0), 0.0);
  let fL = textureSampleLevel(fieldSrc, linSampler, uv - vec2f(texel.x, 0.0), 0.0);
  let fD = textureSampleLevel(fieldSrc, linSampler, uv + vec2f(0.0, texel.y), 0.0);
  let fU = textureSampleLevel(fieldSrc, linSampler, uv - vec2f(0.0, texel.y), 0.0);

  let water = fC.x;
  let sand = fC.y;
  let spd = length(fC.zw);

  var col = vec3f(0.0);
  var alpha = 0.0;

  // 1. Translucent water with depth shading, surface crest highlights & foam.
  let wCov = smoothstep(0.18, 0.58, water);
  if (wCov > 0.001) {
    let gradW = vec2f(fR.x - fL.x, fD.x - fU.x);
    let nW = normalize(vec3f(-gradW.x * 2.6, -gradW.y * 2.6, 1.0));
    let spec = pow(max(dot(nW, normalize(vec3f(-0.22, -0.68, 0.70))), 0.0), 28.0);
    let depth = clamp(water * 0.36, 0.0, 1.0);
    let foam = smoothstep(0.45, 1.35, spd) * 0.55 + smoothstep(0.18, 0.42, length(gradW)) * 0.32;

    var wCol: vec3f;
    if (mode == 0u) {
      let shallow = vec3f(0.34, 0.72, 0.94);
      let deep = vec3f(0.10, 0.36, 0.66);
      wCol = mix(shallow, deep, depth) + vec3f(0.72, 0.90, 1.0) * (spec * 0.42 + foam * 0.26);
    } else {
      let shallow = vec3f(0.36, 0.76, 0.68);
      let deep = vec3f(0.16, 0.46, 0.46);
      let glow = smoothstep(0.86, 0.96, p.y) * 0.45 + smoothstep(0.55, 1.4, spd) * 0.22;
      wCol = mix(shallow, deep, depth) + vec3f(0.72, 0.62, 0.36) * glow * cfg.phys.z + vec3f(0.55, 0.82, 0.78) * (spec * 0.34 + foam * 0.22);
    }
    col = wCol;
    alpha = wCov * 0.88;
  }

  // 2. Granular sand bed (warm golden-ochre pebbles in Mode 0; glowing embers in Mode 1).
  let sCov = smoothstep(0.28, 0.72, sand);
  if (sCov > 0.001) {
    let grainCell = floor(p * 260.0);
    let gRnd = hashU32(u32(grainCell.x) * 1973u + u32(grainCell.y) * 9277u);
    let gradS = vec2f(fR.y - fL.y, fD.y - fU.y);
    let nS = normalize(vec3f(-gradS.x * 3.0, -gradS.y * 3.0, 1.0));
    let shade = 0.68 + 0.32 * max(dot(nS, normalize(vec3f(-0.2, -0.7, 0.7))), 0.0);

    var sCol: vec3f;
    if (mode == 0u) {
      let darkSand = vec3f(0.34, 0.28, 0.16);
      let goldSand = vec3f(0.76, 0.60, 0.30);
      let pebble = mix(darkSand, goldSand, 0.35 + 0.65 * gRnd);
      sCol = mix(pebble * shade, pebble * shade * vec3f(0.82, 0.92, 1.05), clamp(wCov * 0.55, 0.0, 0.55));
    } else {
      let ember = mix(vec3f(0.78, 0.56, 0.26), vec3f(1.08, 0.86, 0.48), gRnd);
      sCol = ember * (0.65 + 0.32 * cfg.phys.z);
    }
    col = mix(col, sCol, sCov);
    alpha = max(alpha, sCov);
  }

  // 3. Rotating 6-blade waterwheel with crisp anti-aliased bevel.
  let wheel = rigidsRO[0];
  let dWh = wheelSdf(p, wheel);
  let whEdge = 1.0 - smoothstep(-0.0018, 0.0022, dWh);
  if (whEdge > 0.001) {
    let n = wheelNormal(p, wheel);
    let bevel = clamp(-dWh / 0.011, 0.0, 1.0);
    let rimLight = 0.78 + 0.28 * max(dot(n, normalize(vec2f(-0.35, -0.94))), 0.0) * (1.0 - 0.5 * bevel);
    var whCol = wheel.col.rgb * rimLight;
    let hubPin = 1.0 - smoothstep(0.012, 0.016, length(p - wheel.pos));
    whCol = mix(whCol, whCol * 0.64, hubPin);
    if (cfg.ctrl.w > 0.01) {
      whCol = mix(whCol, vec3f(1.12, 0.96, 0.72), clamp(cfg.ctrl.w * 0.85, 0.0, 0.92));
    }
    col = mix(col, whCol, whEdge);
    alpha = max(alpha, whEdge);
  }

  // 4. Buoyant rigid luminous floaters with bright core + soft rim.
  for (var i = 1u; i < ${MAX_RIGIDS}u; i++) {
    let fl = rigidsRO[i];
    if (fl.radius < 0.002) { continue; }
    let df = floaterSdf(p, fl);
    let flEdge = 1.0 - smoothstep(-0.0016, 0.0022, df);
    if (flEdge > 0.001) {
      let core = clamp(-df / max(fl.radius * 0.65, 0.005), 0.0, 1.0);
      let isLit = fl.col.a > 0.1;
      let baseCol = select(fl.col.rgb * 0.85, mix(fl.col.rgb * 0.90, vec3f(1.10, 1.06, 1.00), core * 0.42 * clamp(cfg.phys.z, 0.0, 1.1)), isLit);
      let flCol = baseCol * select(0.9, 0.76 + 0.34 * cfg.phys.z, isLit);
      col = mix(col, flCol, flEdge);
      alpha = max(alpha, flEdge);
    }
  }

  // 5. Static studio walls, chute, and weir divider (matte architectural concrete with crisp top highlight).
  let dWall = staticWallSdf(p);
  let wallEdge = 1.0 - smoothstep(-0.0018, 0.0022, dWall);
  if (wallEdge > 0.001) {
    let n = staticWallNormal(p);
    let bevel = 0.76 + 0.26 * max(dot(n, normalize(vec2f(-0.3, -0.95))), 0.0);
    let wallCol = vec3f(0.62, 0.63, 0.65) * bevel;
    col = mix(col, wallCol, wallEdge);
    alpha = max(alpha, wallEdge);
  }

  if (alpha < 0.002) { discard; }
  return vec4f(col, alpha);
}

// ---- Full picture of the mill and of the workshop, lit by the light field of radiance.js. ----
struct Light {
  grid: vec4f,   // width, height of the light field
  optics: vec4f, // strength, bounce, emission, density
  scene: vec4f,  // lamps, backdrop, solids, watermill
  view: vec4f,   // movable lamp, canvas size
  extra: vec4f,
  soft: vec4f,
}
@group(0) @binding(16) var<uniform> light: Light;
@group(0) @binding(17) var giTex: texture_2d<f32>;
@group(0) @binding(18) var sceneTex: texture_2d<f32>;
@group(0) @binding(19) var dyeTex: texture_2d<f32>;
@group(0) @binding(20) var composeDst: texture_storage_2d<rgba16float, write>;
${studioLampWGSL}
// Cubic spline in four bilinear reads: the coarse field gives round edges and even slopes.
fn smoothField(uv: vec2f) -> vec4f {
  let size = vec2f(${FIELD_W}.0, ${FIELD_H}.0);
  let q = uv * size - 0.5;
  let i = floor(q);
  let f = q - i;
  let w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  let w1 = 2.0 / 3.0 - 0.5 * f * f * (2.0 - f);
  let w3 = f * f * f / 6.0;
  let w2 = 1.0 - w0 - w1 - w3;
  let s0 = w0 + w1;
  let s1 = w2 + w3;
  let a = (i - 0.5 + w1 / s0) / size;
  let b = (i + 1.5 + w3 / s1) / size;
  return (textureSampleLevel(fieldSrc, linSampler, a, 0.0) * s0.x + textureSampleLevel(fieldSrc, linSampler, vec2f(b.x, a.y), 0.0) * s1.x) * s0.y
    + (textureSampleLevel(fieldSrc, linSampler, vec2f(a.x, b.y), 0.0) * s0.x + textureSampleLevel(fieldSrc, linSampler, b, 0.0) * s1.x) * s1.y;
}

fn lightAt(uv: vec2f) -> vec3f {
  return textureSampleLevel(giTex, linSampler, clamp(uv, vec2f(0.004), vec2f(0.996)), 0.0).rgb * light.optics.x * select(1.35, 1.25, cfg.sim.w > 0.5);
}

// Ripples carried by the water: two layers of the same noise follow the stream and take turns, so that nothing stretches.
fn rippleNoise(q: vec2f) -> f32 {
  let i = floor(q);
  let f = q - i;
  let s = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  var g: array<f32, 4>;
  for (var c = 0u; c < 4u; c++) {
    let o = vec2f(f32(c & 1u), f32(c >> 1u));
    let k = vec2u(vec2i(i + o) + 4096);
    let a = TAU * hashU32(k.x * 1973u + k.y * 9277u);
    g[c] = dot(vec2f(cos(a), sin(a)), f - o);
  }
  return mix(mix(g[0], g[1], s.x), mix(g[2], g[3], s.x), s.y);
}

fn ripples(p: vec2f, v: vec2f) -> f32 {
  var sum = 0.0;
  for (var layer = 0; layer < 2; layer++) {
    let t = cfg.sim.y / 0.45 + 0.5 * f32(layer);
    let phase = fract(t);
    let q = p - v * (phase - 0.5) * 0.45;
    let s = q * 26.0 + vec2f(floor(t) * 7.31, f32(layer) * 19.7);
    sum += (1.0 - abs(2.0 * phase - 1.0)) * (rippleNoise(s) + 0.45 * rippleNoise(vec2f(0.8 * s.x - 0.6 * s.y, 0.6 * s.x + 0.8 * s.y) * 2.1));
  }
  return sum * (0.25 + 0.75 * smoothstep(0.05, 0.6, length(v)));
}

fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

// Light on the air side of a wall: the coarse field is dark inside the walls, and its steps would show along them.
fn airLight(uv: vec2f) -> vec3f {
  let p = uv * DOMAIN;
  let gap = staticWallSdf(p);
  if (gap < 0.014) { return lightAt(uv + staticWallNormal(p) * (0.014 - gap) / DOMAIN); }
  if (cfg.sim.w < 0.5) {
    let wheel = rigidsRO[0];
    let dw = wheelSdf(p, wheel);
    if (dw < 0.012) { return lightAt(uv + wheelNormal(p, wheel) * (0.012 - max(dw, 0.0)) / DOMAIN); }
  }
  return lightAt(uv);
}

// The wall of the studio with the smoke in front of it.
fn roomAt(uv: vec2f) -> vec3f {
  let lit = airLight(uv);
  let wall = select(vec3f(0.078, 0.083, 0.094), vec3f(0.060, 0.062, 0.070), cfg.sim.w > 0.5) * (vec3f(0.045, 0.052, 0.070) + lit);
  let scene = pow(max(textureSampleLevel(sceneTex, linSampler, uv, 0.0).rgb, vec3f(0.0)), vec3f(2.2));
  let thick = max(textureSampleLevel(dyeTex, linSampler, uv, 0.0).x, 0.0);
  let veil = 1.0 - exp(-0.9 * thick);
  // The smoke shader lights the billows from the wheel: its brightness gives their relief, the light field their colour.
  let relief = clamp(lum(scene) / max(0.16 * veil, 0.004), 0.25, 2.2);
  let smoke = vec3f(0.26, 0.265, 0.28) * (vec3f(0.03, 0.034, 0.045) + lit) * relief;
  return mix(wall, smoke, veil) + lit * 0.012;
}

// One grain per cell of a loose grid: height of its dome in x, its own number in y.
fn grainAt(q: vec2f) -> vec2f {
  let c = floor(q);
  var best = vec2f(9.0, 0.0);
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let n = c + vec2f(f32(i), f32(j));
      let k = u32(n.x + 64.0) * 1973u + u32(n.y + 64.0) * 9277u;
      let d = length(n + 0.5 + 0.95 * (vec2f(hashU32(k), hashU32(k + 77u)) - 0.5) - q);
      if (d < best.x) { best = vec2f(d, hashU32(k + 153u)); }
    }
  }
  return vec2f(1.0 - smoothstep(0.10, 0.72, best.x), best.y);
}

// The mill's wheel: painted boards on an iron hub.
fn millWheel(p: vec2f, uv: vec2f, wheel: Rigid, dw: f32, lit: vec3f) -> vec3f {
  let rel = p - wheel.pos;
  let away = length(rel);
  let n = wheelNormal(p, wheel);
  let inner = clamp(-dw / 0.0115, 0.0, 1.0);
  let facing = lightAt(uv + n * 0.03 / DOMAIN);
  let paint = vec3f(0.100, 0.235, 0.060);
  let board = paint * (vec3f(0.05) + facing * (0.95 - 0.55 * inner) + lit * 0.45);
  // The light of the slider: the paint itself glows.
  let lamp = vec3f(1.5, 1.05, 0.50) * cfg.ctrl.w * cfg.phys.z * (0.35 + 0.65 * inner);
  let hub = wheel.radius * 0.22;
  let rim = smoothstep(hub - 0.010, hub - 0.004, away);
  let iron = vec3f(0.085, 0.090, 0.095) * (vec3f(0.06) + lightAt((wheel.pos - vec2f(0.0, 0.24)) / DOMAIN) * (0.24 - 0.20 * rel.y / hub * (0.3 + 0.7 * rim))) * (1.0 - 0.55 * smoothstep(0.0025, 0.0, abs(away - 0.013)));
  return mix(iron, board + lamp, smoothstep(hub - 0.001, hub + 0.001, away));
}

@compute @workgroup_size(8, 8)
fn composeScene(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(light.view.zw);
  if (id.x >= size.x || id.y >= size.y) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  let p = uv * DOMAIN;
  let px = 1.0 / light.view.w; // one pixel, in units of the scene
  let scene = textureLoad(sceneTex, id.xy, 0);
  let lit = airLight(uv);
  let glow = cfg.phys.z;
  let workshop = cfg.sim.w > 0.5;

  let e = 1.0 / vec2f(${FIELD_W}.0, ${FIELD_H}.0);
  // Against a wall the field thins out: reading it a little further makes the water touch the wall.
  let gap = staticWallSdf(p);
  var at = uv;
  if (gap < 0.016) { at += staticWallNormal(p) * (0.016 - gap) / DOMAIN; }
  let f = smoothField(at);
  let all = f.x + f.y;
  var col = vec3f(0.0);

  // Water: clear, bent at its edges, tinted by its thickness.
  let near = all > 0.02;
  var cover = 0.0;
  if (near) {
    let r = smoothField(at + vec2f(e.x, 0.0));
    let l = smoothField(at - vec2f(e.x, 0.0));
    let d = smoothField(at + vec2f(0.0, e.y));
    let u = smoothField(at - vec2f(0.0, e.y));
    let grad = vec2f(r.x + r.y - l.x - l.y, d.x + d.y - u.x - u.y) / (2.0 * 0.005);
    let steep = max(length(grad), 2.0);
    cover = clamp((all - 0.42) / (steep * px) + 0.5, 0.0, 1.0);
    let thick = smoothstep(0.38, 1.0, all);
    // The dome of the edge flattens out towards the middle.
    let h0 = ripples(p, f.zw);
    let wave = vec2f(ripples(p + vec2f(0.0022, 0.0), f.zw) - h0, ripples(p + vec2f(0.0, 0.0022), f.zw) - h0) / 0.0022;
    let slope = -grad * 0.026 * (1.0 - thick * 0.80) - wave * select(0.028, 0.038, workshop) * thick;
    let n = normalize(vec3f(slope, 1.0));
    let bent = uv - n.xy * (0.050 * thick + 0.010) / DOMAIN;
    let behind = roomAt(bent);
    let depth = 0.35 + 1.25 * thick;
    let through = exp(-select(vec3f(1.15, 0.42, 0.12), vec3f(0.95, 0.20, 0.15), workshop) * depth);
    // Light scattered in the water itself.
    let body = select(vec3f(0.003, 0.030, 0.085), vec3f(0.003, 0.030, 0.038), workshop) * (vec3f(0.06) + vec3f(lum(lit)) * 0.6 + lit * 0.4) * thick;
    // The surface mirrors the light that comes from its own side,
    // and only the side that faces a light shines.
    let outside = min(lightAt(uv + n.xy * 0.085 / DOMAIN), vec3f(1.6));
    let inside = lightAt(uv - n.xy * 0.085 / DOMAIN);
    let mirror = outside * max(1.15 - lum(inside) / max(lum(outside), 1e-4), 0.0) * (0.05 + 0.95 * smoothstep(0.02, 0.55, 1.0 - n.z)) * 1.1 * smoothstep(0.0, 0.018, gap);
    let foam = smoothstep(0.9, 2.0, length(f.zw)) * (1.0 - thick * 0.75) * 0.25;
    col = mix(behind * through * 1.6 + body, vec3f(0.55) * (vec3f(0.03) + lit), foam) + mirror;
  }
  if (cover < 0.999) {
    let spray = smoothstep(0.04, 0.40, all) * smoothstep(0.7, 1.6, length(f.zw)) * 0.20;
    let room = mix(roomAt(uv), vec3f(0.42, 0.47, 0.50) * (vec3f(0.03) + lit), spray);
    col = mix(room, col, cover);
  }

  // Embers under the water: dark coals, and the fire between them.
  let bed = smoothstep(0.30, 0.62, f.y);
  if (bed > 0.001) {
    if (workshop) {
      let coal = grainAt(p * 105.0);
      let breath = 0.5 + 0.5 * sin(cfg.sim.y * (0.5 + coal.y * 0.9) + coal.y * 40.0);
      // Patches of the bed are hot and others go out, slowly.
      let wave = 0.5 + 0.25 * sin(p.x * 11.0 + 2.0 * sin(p.y * 17.0) + cfg.sim.y * 0.23) + 0.25 * sin(p.x * 27.0 - cfg.sim.y * 0.31 + p.y * 40.0);
      let heat = clamp((0.20 + 0.70 * wave * wave) * (0.45 + 0.35 * coal.y + 0.30 * breath * coal.y) * (1.25 - 0.75 * coal.x), 0.0, 1.0) * glow;
      let fire = vec3f(1.9, 0.30, 0.022) * heat * heat + vec3f(1.6, 0.95, 0.30) * pow(heat, 6.0) * 1.6;
      let ash = vec3f(0.060, 0.050, 0.046) * (0.35 + 0.65 * coal.x) * (vec3f(0.04) + lit);
      col = mix(col, fire + ash, bed);
    } else {
      // Sand: small grains of several golds, darker and bluer with the water above.
      let grain = grainAt(p * 210.0);
      let gold = mix(vec3f(0.20, 0.13, 0.055), vec3f(0.66, 0.46, 0.20), 0.25 + 0.75 * grain.y) * (0.45 + 0.55 * grain.x);
      col = mix(col, gold * (vec3f(0.20) + lit * 1.8) * mix(vec3f(1.0), vec3f(0.62, 0.84, 1.0), cover * 0.8), bed);
    }
  }

  // Obstacles drawn by the user keep their own picture, under the light of the room.
  if (light.scene.z > 0.5) {
    let drawn = textureSampleLevel(solidTex, linSampler, uv, 0.0).g;
    let stone = pow(max(scene.rgb, vec3f(0.0)), vec3f(2.2)) * (0.28 + lit * 1.25);
    col = mix(stone, col, smoothstep(-0.002, 0.002, drawn));
  }

  let wheel = rigidsRO[0];
  let dw = wheelSdf(p, wheel);
  if (dw < 0.006 && !workshop) {
    col = mix(col, millWheel(p, uv, wheel, dw, lit), clamp(0.5 - dw / px, 0.0, 1.0));
  } else if (dw < 0.006) {
    // Six glass tubes with a filament, held by a hub of dark metal.
    let rel = p - wheel.pos;
    let away = length(rel);
    let n = wheelNormal(p, wheel);
    let edge = clamp(0.5 - dw / px, 0.0, 1.0);
    let along = away / wheel.radius;
    let round = clamp(-dw / 0.0115, 0.0, 1.0); // 0 at the edge of the tube, 1 on its axis
    let on = cfg.ctrl.w * glow;
    let core = smoothstep(0.62, 0.96, round);
    let tube = vec3f(0.95, 0.20, 0.022) * (0.25 + 0.75 * round * round) + vec3f(3.0, 1.75, 0.70) * core;
    let glass = vec3f(0.05) * (vec3f(0.05) + lit) + lightAt(uv + n * 0.03 / DOMAIN) * (1.0 - round) * 0.10;
    var body = glass + tube * on;
    let facing = lightAt(uv + n * 0.03 / DOMAIN);
    let metal = vec3f(0.16, 0.15, 0.145) * (vec3f(0.05) + facing * (1.1 - 0.75 * round) + lit * 0.25) * 0.7;
    let collar = max(1.0 - smoothstep(0.330, 0.336, along), smoothstep(0.955, 0.961, along));
    body = mix(body, metal, collar);
    // The hub: a turned disc with a bolt.
    let disc = 1.0 - smoothstep(-px, px, away - wheel.radius * 0.22);
    let turned = 0.94 + 0.06 * cos(away * 700.0);
    let boltEdge = smoothstep(0.0025, 0.0, abs(away - 0.014));
    let shine = mix(lightAt((wheel.pos + vec2f(-0.05, -0.20)) / DOMAIN) * 0.6, lightAt(uv + rel * 1.2 / DOMAIN), smoothstep(0.3, 1.0, away / (wheel.radius * 0.22)) * 0.6);
    let hub = vec3f(0.060, 0.058, 0.060) * (vec3f(0.05) + shine) * turned * (1.0 - 0.6 * boltEdge);
    body = mix(body, hub, disc);
    col = mix(col, body, edge);
  }

  // Floaters: lit from inside, bright in the middle.
  for (var i = 1u; i < ${MAX_RIGIDS}u; i++) {
    let fl = rigidsRO[i];
    if (fl.radius < 0.002) { continue; }
    let df = floaterSdf(p, fl);
    if (df > 0.004) { continue; }
    let heart = smoothstep(0.0, 0.85, -df / (fl.radius * 0.6));
    let hue = pow(fl.col.rgb, vec3f(2.4));
    let shell = hue * (0.55 + 0.9 * heart) * (0.25 + glow) + vec3f(1.0, 0.97, 0.9) * heart * heart * 0.55 * glow;
    col = mix(col, shell + vec3f(0.06) * lit, clamp(0.5 - df / px, 0.0, 1.0));
  }

  // Walls, chute and ramps: painted metal that catches the light on its edges.
  if (gap < 0.004) {
    let n = staticWallNormal(p);
    let face = clamp(-gap / 0.011, 0.0, 1.0);
    let steel = select(vec3f(0.15, 0.154, 0.166), vec3f(0.105, 0.108, 0.118), workshop) * (vec3f(0.06) + lightAt(uv + n * 0.022 / DOMAIN) * (0.22 + 0.95 * (1.0 - face) * (1.0 - face)));
    col = mix(col, steel, clamp(0.5 - gap / px, 0.0, 1.0));
  }

  let lamp = studioLamp(uv, u32(light.scene.x + 0.5), light.view.xy);
  if (lamp.a > 0.05) { col = max(col, lamp.rgb * 0.16 * min(lamp.a, 1.0)); }

  let shown = pow(max(col, vec3f(0.0)), vec3f(1.0 / 2.2));
  textureStore(composeDst, id.xy, vec4f(mix(scene.rgb, shown, min(light.scene.y, 1.0)), 1.0));
}
`;

export async function makeWatermill(device, format = "rgba16float") {
  const module = device.createShaderModule({ label: "watermill-mpm", code: watermillShader });
  const compNames = ["seedRigids", "seedParticles", "clearGrid", "p2g", "updateGrid", "g2p", "stepRigids", "buildFields", "composeScene"];
  const [seedRigidsPipe, seedParticlesPipe, clearGridPipe, p2gPipe, updateGridPipe, g2pPipe, stepRigidsPipe, buildFieldsPipe, composePipe] = await Promise.all(
    compNames.map(entryPoint => device.createComputePipelineAsync({
      label: "wm:" + entryPoint,
      layout: "auto",
      compute: { module, entryPoint }
    }))
  );

  const drawPipe = await device.createRenderPipelineAsync({
    label: "wm:draw",
    layout: "auto",
    vertex: { module, entryPoint: "vsFull" },
    fragment: {
      module,
      entryPoint: "fsDraw",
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

  const linSampler = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  const paramBuf = device.createBuffer({ label: "wmParams", size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const paramData = new Float32Array(16);
  const emptyStrokeBuf = device.createBuffer({ label: "wmEmptyStrokes", size: 64, usage: GPUBufferUsage.STORAGE });

  let allocated = false;
  let enabled = false;
  let composed = 0; // 1: the whole picture is made by compose(), and draw() has nothing to do
  let composeGroup = null, composeViews = [];
  let particleCount = 65536;
  let lastMode = -1;
  let needSeed = true;

  let particlesBuf = null;
  let gridAtomicBuf = null;
  let gridVelBuf = null;
  let rigidsBuf = null;
  let wheelAccumBuf = null;
  let fieldTex = null, fieldView = null;
  let mediumTex = null, mediumView = null;
  let dustTex = null, dustView = null;

  let groups = null;
  let lastSolidView = null;
  let lastStrokeBuf = null;

  function makeGroup(pipe, entries) {
    return device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: Object.entries(entries).map(([binding, resource]) => ({
        binding: Number(binding),
        resource: resource instanceof GPUBuffer ? { buffer: resource } : resource
      }))
    });
  }

  function ensureAllocated(count) {
    if (allocated && particleCount === count) return;
    particlesBuf?.destroy();
    gridAtomicBuf?.destroy();
    gridVelBuf?.destroy();
    rigidsBuf?.destroy();
    wheelAccumBuf?.destroy();
    fieldTex?.destroy();
    mediumTex?.destroy();
    dustTex?.destroy();

    particleCount = count;
    const bufUsage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    particlesBuf = device.createBuffer({ label: "wmParticles", size: count * 48, usage: bufUsage });
    gridAtomicBuf = device.createBuffer({ label: "wmGridAtomic", size: GRID_W * GRID_H * 16, usage: GPUBufferUsage.STORAGE });
    gridVelBuf = device.createBuffer({ label: "wmGridVel", size: GRID_W * GRID_H * 16, usage: GPUBufferUsage.STORAGE });
    rigidsBuf = device.createBuffer({ label: "wmRigids", size: MAX_RIGIDS * 48, usage: bufUsage });
    wheelAccumBuf = device.createBuffer({ label: "wmWheelAccum", size: 16, usage: GPUBufferUsage.STORAGE });

    const texUsage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST;
    fieldTex = device.createTexture({ label: "wmField", size: [FIELD_W, FIELD_H], format: "rgba16float", usage: texUsage });
    mediumTex = device.createTexture({ label: "wmGiMedium", size: [FIELD_W, FIELD_H], format: "rgba16float", usage: texUsage });
    dustTex = device.createTexture({ label: "wmDust", size: [FIELD_W, FIELD_H], format: "rgba16float", usage: texUsage });
    fieldView = fieldTex.createView();
    mediumView = mediumTex.createView();
    dustView = dustTex.createView();

    allocated = true;
    needSeed = true;
    groups = null;
    composeViews = [];
  }

  function update(pass, _velocityView, solidView, strokeBuf, strokeCount, config, dt, time, reset, canvas, _colors, solidActive) {
    enabled = !!config.watermillEnabled;
    if (!enabled) return;

    const quality = config.quality ?? "standard";
    const wantedCount = quality === "eco" ? 32768 : quality === "ultra" ? 98304 : 65536;
    ensureAllocated(wantedCount);

    const mode = Number(config.watermillMode ?? 0);
    composed = config.giEnabled ? Math.min(1, config.giBackdrop ?? 0) : 0;
    if (reset || mode !== lastMode) {
      needSeed = true;
      lastMode = mode;
    }

    const effStrokes = strokeBuf ?? emptyStrokeBuf;
    const effStrokeCount = strokeBuf ? (strokeCount ?? 0) : 0;
    if (!groups || lastSolidView !== solidView || lastStrokeBuf !== effStrokes) {
      groups = {
        seedRigids: makeGroup(seedRigidsPipe, { 0: paramBuf, 6: rigidsBuf }),
        seedParticles: makeGroup(seedParticlesPipe, { 0: paramBuf, 1: particlesBuf }),
        clearGrid: makeGroup(clearGridPipe, { 0: paramBuf, 3: gridAtomicBuf, 8: wheelAccumBuf }),
        p2g: makeGroup(p2gPipe, { 0: paramBuf, 2: particlesBuf, 3: gridAtomicBuf }),
        updateGrid: makeGroup(updateGridPipe, {
          0: paramBuf, 3: gridAtomicBuf, 4: gridVelBuf, 7: rigidsBuf, 8: wheelAccumBuf, 9: effStrokes, 10: solidView, 11: linSampler
        }),
        g2p: makeGroup(g2pPipe, { 0: paramBuf, 1: particlesBuf, 5: gridVelBuf, 7: rigidsBuf }),
        stepRigids: makeGroup(stepRigidsPipe, {
          0: paramBuf, 5: gridVelBuf, 6: rigidsBuf, 8: wheelAccumBuf, 9: effStrokes
        }),
        buildFields: makeGroup(buildFieldsPipe, {
          0: paramBuf, 5: gridVelBuf, 7: rigidsBuf, 13: fieldView, 14: mediumView, 15: dustView
        }),
        draw: makeGroup(drawPipe, {
          0: paramBuf, 7: rigidsBuf, 11: linSampler, 12: fieldView
        })
      };
      lastSolidView = solidView;
      lastStrokeBuf = effStrokes;
    }

    const clampedDt = Math.max(0, Math.min(1 / 30, dt ?? 0));
    const substeps = clampedDt > 0 ? 4 : 0;
    const dtSub = substeps > 0 ? clampedDt / substeps : 0;
    const aspect = (canvas && canvas.width && canvas.height) ? (canvas.width / canvas.height) : 1.6;
    const gravity = Math.max(0.2, Math.min(2.2, config.watermillGravity ?? 1.0));
    const flowRate = Math.max(0.0, Math.min(2.0, config.watermillFlow ?? 1.0));
    const glowStrength = Math.max(0.0, Math.min(2.5, config.watermillGlow ?? 1.1));
    const sandRatio = mode === 0 ? 0.24 : 0.22;
    const wheelGlow = mode === 1 ? Math.max(0.0, Math.min(1.8, config.watermillWheelGlow ?? 0.95)) : Math.max(0.0, Math.min(1.8, config.watermillWheelGlow ?? 0.0));

    paramData.set([
      dtSub, time ?? 0, particleCount, mode,
      gravity, flowRate, glowStrength, sandRatio,
      effStrokeCount, solidActive ? 1 : 0, aspect, wheelGlow,
      1.6 / GRID_W, GRID_W / 1.6, GRID_W, GRID_H
    ], 0);
    device.queue.writeBuffer(paramBuf, 0, paramData);

    const pWG = Math.ceil(particleCount / 128);
    const clearWG = Math.ceil((GRID_W * GRID_H * 4) / 256);
    const gridWGX = Math.ceil(GRID_W / 8), gridWGY = Math.ceil(GRID_H / 8);

    if (needSeed) {
      pass.setPipeline(seedRigidsPipe);
      pass.setBindGroup(0, groups.seedRigids);
      pass.dispatchWorkgroups(1);

      pass.setPipeline(seedParticlesPipe);
      pass.setBindGroup(0, groups.seedParticles);
      pass.dispatchWorkgroups(pWG);

      // Populate grid immediately so f0 renders the full reservoir, pool, sand, wheel, and floaters cleanly!
      pass.setPipeline(clearGridPipe);
      pass.setBindGroup(0, groups.clearGrid);
      pass.dispatchWorkgroups(clearWG);

      pass.setPipeline(p2gPipe);
      pass.setBindGroup(0, groups.p2g);
      pass.dispatchWorkgroups(pWG);

      pass.setPipeline(updateGridPipe);
      pass.setBindGroup(0, groups.updateGrid);
      pass.dispatchWorkgroups(gridWGX, gridWGY);
      needSeed = false;
    }

    for (let s = 0; s < substeps; s++) {
      pass.setPipeline(clearGridPipe);
      pass.setBindGroup(0, groups.clearGrid);
      pass.dispatchWorkgroups(clearWG);

      pass.setPipeline(p2gPipe);
      pass.setBindGroup(0, groups.p2g);
      pass.dispatchWorkgroups(pWG);

      pass.setPipeline(updateGridPipe);
      pass.setBindGroup(0, groups.updateGrid);
      pass.dispatchWorkgroups(gridWGX, gridWGY);

      pass.setPipeline(g2pPipe);
      pass.setBindGroup(0, groups.g2p);
      pass.dispatchWorkgroups(pWG);

      pass.setPipeline(stepRigidsPipe);
      pass.setBindGroup(0, groups.stepRigids);
      pass.dispatchWorkgroups(1);
    }

    pass.setPipeline(buildFieldsPipe);
    pass.setBindGroup(0, groups.buildFields);
    pass.dispatchWorkgroups(Math.ceil(FIELD_W / 8), Math.ceil(FIELD_H / 8));
  }

  function draw(pass) {
    if (!enabled || !allocated || !groups || composed === 1) return;
    pass.setPipeline(drawPipe);
    pass.setBindGroup(0, groups.draw);
    pass.draw(3);
  }

  // Full picture of the scene, lit by the light field of radiance.js.
  function compose(pass, { params, giView, sceneView, dyeView, solidView, outView, width, height }) {
    const views = [params, giView, sceneView, dyeView, solidView, outView];
    if (views.some((v, i) => v !== composeViews[i])) {
      composeViews = views;
      composeGroup = makeGroup(composePipe, { 0: paramBuf, 7: rigidsBuf, 11: linSampler, 12: fieldView, 16: params, 17: giView, 18: sceneView, 19: dyeView, 10: solidView, 20: outView });
    }
    pass.setPipeline(composePipe);
    pass.setBindGroup(0, composeGroup);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
  }

  const getComposer = () => isActive() && composed > 0 ? { draw: compose, dim: lastMode === 1 ? 0.5 : 0 } : null; // the workshop is a dark room: its lamps are turned down

  function isActive() { return enabled && allocated; }
  function getMediumView() { return isActive() ? mediumView : null; }
  function getDustView() { return (isActive() && lastMode === 1) ? dustView : null; }

  const keep = () => isActive() ? { gpu: [particlesBuf, rigidsBuf, fieldTex, mediumTex, dustTex], memo: { lastMode } } : null;
  function recall(memo) { ({ lastMode } = memo); }

  return { update, draw, isActive, getComposer, getMediumView, getDustView, keep, recall };
}
