// Bidirectional Rigid Bodies, Wind Turbine & Articulated Airfoil Vane (WebGPU).
// Coupled two-way to Sillage's 2D Navier-Stokes MAC velocity field via forceTex (320x200).
// Modes (config.rigidsMode):
//   0 = Eolienne / Turbine (6-blade rigid rotor with bidirectional wake push)
//   1 = Bouees / Billes flottantes (16 rigid circular buoys with elastic + SDF collisions)
//   2 = Girouette / Aile articulee (pivoting NACA-0018 vane aligning & oscillating in flow)
// Strictly lazy-allocated: zero GPU buffers, textures, or pipelines when !config.rigidsEnabled.

import { readFloats } from "./contracts.js";

const MAX_BODIES = 16;
const FORCE_W = 320;
const FORCE_H = 200;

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

const rigidsShader = /* wgsl */ `
struct RigidParams {
  // dt, simTime, rigidsMode (0/1/2), initFlag (0/1)
  simCfg: vec4f,
  // coupling (0..2), sizeScale (0.5..1.8), bodyCount, strokeCount
  physCfg: vec4f,
  // tunnel (0/1), solidEnabled (0/1), inflow, phaseShift
  boundsCfg: vec4f,
  // canvasAspect, tunnelShift, sunX, sunY
  viewCfg: vec4f,
  // exposure, saturation, brushRadius, brushForce
  styleCfg: vec4f,
  colors: array<vec4f, 8>,
  // place of the turbine or the vane, or of the held buoy; held buoy (index + 1, 0 = none)
  place: vec4f,
}

struct Stroke {
  seg: vec4f,
  force: vec4f,
  style: vec4f,
  tint: vec4f,
}

struct RigidBody {
  pos: vec2f,
  vel: vec2f,
  angle: f32,
  omega: f32,
  radius: f32,
  mass: f32,
  hue: f32,
  kind: f32,
  spinVis: f32,
  extra: f32,
}

@group(0) @binding(0) var<uniform> cfg: RigidParams;
@group(0) @binding(1) var velocityTex: texture_2d<f32>;
@group(0) @binding(2) var solidTex: texture_2d<f32>;
@group(0) @binding(3) var linSampler: sampler;
@group(0) @binding(4) var<storage, read> strokesBuf: array<Stroke>;
@group(0) @binding(5) var<storage, read_write> bodiesRW: array<RigidBody>;
@group(0) @binding(6) var<storage, read> bodiesRO: array<RigidBody>;
@group(0) @binding(7) var forceDst: texture_storage_2d<rgba16float, write>;

const ASPECT: vec2f = vec2f(1.6, 1.0);
const INV_ASPECT: vec2f = vec2f(0.625, 1.0);
const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn hashU32(seedIn: u32) -> f32 {
  var x = seedIn;
  x = (x ^ (x >> 16u)) * 0x7feb352du;
  x = (x ^ (x >> 15u)) * 0x846ca68bu;
  return f32(x ^ (x >> 16u)) / 4294967296.0;
}

fn wrapAngle(a: f32) -> f32 {
  return a - TAU * floor((a + PI) / TAU);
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

// Physical velocity in height-normalized units/s (isotropic 1.6 x 1.0 domain).
fn sampleVelocityPhys(uv: vec2f) -> vec2f {
  return sampleVelocityUv(uv) * ASPECT;
}

fn samplePalette(uRaw: f32) -> vec3f {
  let u = fract(uRaw + cfg.boundsCfg.w) * 8.0;
  let i0 = u32(u) & 7u;
  let i1 = (i0 + 1u) & 7u;
  return mix(cfg.colors[i0].rgb, cfg.colors[i1].rgb, fract(u));
}

fn distToSegment(p: vec2f, a: vec2f, b: vec2f) -> vec2f {
  let pa = p - a;
  let ba = b - a;
  let denom = max(dot(ba, ba), 1e-6);
  let h = clamp(dot(pa, ba) / denom, 0.0, 1.0);
  return vec2f(length(pa - ba * h), h);
}

// Signed distance to a symmetrical NACA-0018 airfoil in local coordinates:
// x = 0 at leading edge, x = chord at trailing edge; pivot is at x = 0.25 * chord.
fn nacaHalfThick(tNorm: f32, chord: f32) -> f32 {
  let t = clamp(tNorm, 0.0, 1.0);
  let thick = 0.18 * (
    0.2969 * sqrt(max(t, 1e-5))
    - 0.1260 * t
    - 0.3516 * t * t
    + 0.2843 * t * t * t
    - 0.1015 * t * t * t * t
  );
  return max(thick * chord * 5.0 * 0.22, 0.0025 * chord);
}

fn sdAirfoil(localPos: vec2f, chord: f32) -> vec3f {
  // localPos.x is along chord from pivot (-0.25*chord .. +0.75*chord).
  let xFromLe = localPos.x + 0.25 * chord;
  let u = clamp(xFromLe / max(chord, 1e-4), 0.0, 1.0);
  let halfT = nacaHalfThick(u, chord);
  let clampedX = clamp(xFromLe, 0.0, chord);
  let dx = xFromLe - clampedX;
  let dy = abs(localPos.y) - halfT;
  let outside = length(vec2f(dx, max(dy, 0.0)));
  let inside = min(max(abs(xFromLe - 0.5 * chord) - 0.5 * chord, dy), 0.0);
  return vec3f(outside + inside, u, halfT);
}

fn strokeImpulseAt(uv: vec2f) -> vec2f {
  let sCount = min(u32(cfg.physCfg.w), 256u);
  let baseR = max(cfg.styleCfg.z, 0.015);
  var acc = vec2f(0.0);
  for (var si = 0u; si < sCount; si++) {
    let st = strokesBuf[si];
    let kind = u32(st.style.x + 0.5);
    let rScale = max(st.force.w, 0.25);
    let rad = baseR * rScale * 1.4;
    let pPhys = uv * ASPECT;
    let aPhys = st.seg.xy * ASPECT;
    let bPhys = st.seg.zw * ASPECT;
    let dSeg = distToSegment(pPhys, aPhys, bPhys);
    let dist = dSeg.x;
    if (dist > rad * 2.5) {
      continue;
    }
    let w = exp(-(dist * dist) / max(rad * rad * 0.75, 1e-5));
    if (kind == 0u) {
      // Brush stroke: force.xy is cells/s -> physical units/s via / 200.0
      acc += (st.force.xy / 200.0) * w * 1.8;
    } else if (kind == 1u) {
      // Vortex
      let d = pPhys - aPhys;
      let lenD = max(length(d), 1e-4);
      let tang = vec2f(-d.y, d.x) / lenD;
      acc += tang * st.force.z * st.style.w * w * 0.65;
    } else if (kind == 2u) {
      // Black hole / sink
      let d = aPhys - pPhys;
      let lenD = max(length(d), 1e-4);
      acc += (d / lenD) * st.style.w * w * 0.55;
    } else if (kind == 3u) {
      // Jet
      acc += st.force.xy * st.style.w * w * 0.45;
    }
  }
  return acc;
}

@compute @workgroup_size(1)
fn stepRigids() {
  let dt = clamp(cfg.simCfg.x, 0.0, 0.033);
  let simTime = cfg.simCfg.y;
  let rMode = u32(cfg.simCfg.z + 0.5);
  let doInit = cfg.simCfg.w > 0.5;
  let sizeScale = clamp(cfg.physCfg.y, 0.5, 1.8);
  let tunnel = cfg.boundsCfg.x > 0.5;
  let hasSolid = cfg.boundsCfg.y > 0.5;

  if (doInit) {
    if (rMode == 0u) {
      // Mode 0: 6-blade wind turbine
      var b: RigidBody;
      b.pos = cfg.place.xy;
      b.vel = vec2f(0.0);
      b.angle = 0.22;
      b.omega = select(0.4, 1.6, tunnel);
      b.radius = 0.16 * sizeScale;
      b.mass = 1.0;
      b.hue = 0.15;
      b.kind = 0.0;
      b.spinVis = 0.3;
      b.extra = 6.0;
      bodiesRW[0] = b;
      for (var i = 1u; i < 16u; i++) {
        var emptyB: RigidBody;
        emptyB.pos = vec2f(-2.0, -2.0);
        emptyB.radius = 0.0;
        emptyB.kind = -1.0;
        bodiesRW[i] = emptyB;
      }
    } else if (rMode == 1u) {
      // Mode 1: 16 floating buoys / balls
      for (var i = 0u; i < 16u; i++) {
        var b: RigidBody;
        let colIdx = i % 4u;
        let rowIdx = i / 4u;
        let h1 = hashU32(i * 197u + 13u);
        let h2 = hashU32(i * 311u + 29u);
        let h3 = hashU32(i * 521u + 47u);
        var px = 0.18 + f32(colIdx) * 0.21 + (h1 - 0.5) * 0.08;
        var py = 0.20 + f32(rowIdx) * 0.20 + (h2 - 0.5) * 0.08;
        if (tunnel) {
          px = 0.14 + f32(colIdx) * 0.22 + (h1 - 0.5) * 0.06;
        }
        let rad = (0.025 + 0.017 * h3) * sizeScale;
        var pCand = vec2f(px, py);
        if (hasSolid) {
          for (var attempt = 0u; attempt < 8u; attempt++) {
            let s = sampleSolidUv(pCand);
            if (s.g > rad + 0.015) {
              break;
            }
            let nLen = length(s.ba);
            if (nLen > 1e-4) {
              pCand = clamp(pCand + (s.ba / nLen) * (rad + 0.02 - s.g) * INV_ASPECT, vec2f(0.06), vec2f(0.94));
            } else {
              pCand = vec2f(
                0.15 + 0.70 * hashU32(i * 701u + attempt * 97u + 3u),
                0.15 + 0.70 * hashU32(i * 809u + attempt * 113u + 7u)
              );
            }
          }
        }
        b.pos = pCand;
        b.vel = sampleVelocityUv(pCand) * 0.6;
        b.angle = h1 * TAU;
        b.omega = (h2 - 0.5) * 1.4;
        b.radius = rad;
        b.mass = rad * rad * 900.0;
        b.hue = (f32(i) + 0.35) / 16.0;
        b.kind = 1.0;
        b.spinVis = 0.0;
        b.extra = 0.7 + 0.6 * h3;
        bodiesRW[i] = b;
      }
    } else {
      // Mode 2: Articulated airfoil weathervane
      var b: RigidBody;
      b.pos = cfg.place.xy;
      b.vel = vec2f(0.0);
      b.angle = select(-0.18, 0.28, tunnel);
      b.omega = 0.0;
      b.radius = 0.28 * sizeScale; // chord length in physical space
      b.mass = 1.0;
      b.hue = 0.58;
      b.kind = 2.0;
      b.spinVis = 0.0;
      b.extra = 0.25; // pivot fraction along chord
      bodiesRW[0] = b;
      for (var i = 1u; i < 16u; i++) {
        var emptyB: RigidBody;
        emptyB.pos = vec2f(-2.0, -2.0);
        emptyB.radius = 0.0;
        emptyB.kind = -1.0;
        bodiesRW[i] = emptyB;
      }
    }
    return;
  }

  if (dt <= 0.0) {
    // Keep radius/pivot updated live while paused
    if (rMode == 0u) {
      var b = bodiesRW[0];
      b.pos = cfg.place.xy;
      b.radius = 0.16 * sizeScale;
      bodiesRW[0] = b;
    } else if (rMode == 2u) {
      var b = bodiesRW[0];
      b.pos = cfg.place.xy;
      b.radius = 0.28 * sizeScale;
      bodiesRW[0] = b;
    } else if (cfg.place.z > 0.5) {
      bodiesRW[u32(cfg.place.z) - 1u].pos = cfg.place.xy;
    }
    return;
  }

  if (rMode == 0u) {
    // --- Mode 0: 6-Blade Wind Turbine ---
    var b = bodiesRW[0];
    b.pos = cfg.place.xy;
    let rad = 0.16 * sizeScale;
    b.radius = rad;
    let centerPhys = b.pos * ASPECT;

    var torque = 0.0;
    let bladeCount = 6u;
    for (var bi = 0u; bi < bladeCount; bi++) {
      let theta = b.angle + f32(bi) * (TAU / 6.0);
      let dirR = vec2f(cos(theta), sin(theta));
      let dirT = vec2f(-dirR.y, dirR.x);
      for (var si = 0u; si < 5u; si++) {
        let frac = 0.24 + f32(si) * 0.175;
        let rDist = frac * rad;
        let sampleUv = (centerPhys + dirR * rDist) * INV_ASPECT;
        let vFluid = sampleVelocityPhys(sampleUv) + strokeImpulseAt(sampleUv) * 1.4;
        let vBlade = dirT * (b.omega * rDist);
        let vRel = vFluid - vBlade;

        // Asymmetric cupped-blade drag + tangential catch so uniform wind spins rotor cleanly
        let vt = dot(vRel, dirT);
        let vr = dot(vRel, dirR);
        let cd = select(0.58, 1.55, vt > 0.0);
        let cupCatch = vt * cd + abs(vr) * 0.26 * select(1.0, -0.35, vr < 0.0);
        let speedRel = length(vRel);
        let fTang = cupCatch * (0.65 + 1.35 * min(speedRel, 2.5));
        torque += rDist * fTang;
      }
    }

    let inertia = max(rad * rad * 1.15, 0.008);
    let alpha = torque / inertia;
    b.omega = (b.omega + alpha * dt * 0.85) * exp(-dt * 0.55);
    b.omega = clamp(b.omega, -14.0, 14.0);
    b.angle = wrapAngle(b.angle + b.omega * dt);
    b.spinVis = mix(b.spinVis, clamp(abs(b.omega) / 8.0, 0.0, 1.0), 1.0 - exp(-dt * 6.0));
    bodiesRW[0] = b;
  } else if (rMode == 1u) {
    // --- Mode 1: 16 Floating Buoys / Balls ---
    let count = 16u;
    let dragRate = 4.6;
    for (var i = 0u; i < count; i++) {
      var b = bodiesRW[i];
      let rad = (0.025 + 0.017 * hashU32(i * 521u + 47u)) * sizeScale;
      b.radius = rad;
      b.mass = rad * rad * 900.0;

      let vFluid = sampleVelocityPhys(b.pos);
      let eps = rad * 0.75;
      let vRight = sampleVelocityPhys(b.pos + vec2f(eps * INV_ASPECT.x, 0.0));
      let vLeft = sampleVelocityPhys(b.pos - vec2f(eps * INV_ASPECT.x, 0.0));
      let vDown = sampleVelocityPhys(b.pos + vec2f(0.0, eps));
      let vUp = sampleVelocityPhys(b.pos - vec2f(0.0, eps));
      let localCurl = ((vRight.y - vLeft.y) - (vDown.x - vUp.x)) / max(2.0 * eps, 0.01);

      var vPhys = b.vel * ASPECT;
      let rel = vFluid - vPhys;
      let dragAlpha = 1.0 - exp(-dt * dragRate / max(sqrt(b.mass), 0.55));
      vPhys += rel * dragAlpha;

      // Magnus lift from spin x relative flow
      let magnus = vec2f(-rel.y, rel.x) * clamp(b.omega, -10.0, 10.0) * 0.065;
      vPhys += magnus * dt;

      // Interactive strokes
      vPhys += strokeImpulseAt(b.pos) * dt * 8.0;

      // Gentle ambient buoyancy drift if still
      let drift = vec2f(sin(simTime * 0.7 + f32(i) * 1.9), cos(simTime * 0.6 + f32(i) * 2.3)) * 0.004;
      vPhys += drift * dt;

      let spd = length(vPhys);
      if (spd > 1.8) {
        vPhys *= 1.8 / spd;
      }
      // The hand carries this one: it still pushes the others, and keeps its speed when let go.
      if (i + 1u == u32(cfg.place.z)) {
        vPhys = (cfg.place.xy - b.pos) * ASPECT * min(18.0, 1.0 / dt);
      }

      var pPhys = b.pos * ASPECT + vPhys * dt;

      // Angular velocity tracks local vorticity
      b.omega = mix(b.omega, clamp(localCurl * 0.45, -12.0, 12.0), 1.0 - exp(-dt * 4.5));
      b.angle = wrapAngle(b.angle + b.omega * dt);

      // Domain boundary handling
      if (tunnel) {
        if (pPhys.x > 1.6 + rad * 1.1) {
          pPhys.x = -rad * 0.9;
          pPhys.y = clamp(0.14 + 0.72 * hashU32(i * 977u + u32(simTime * 60.0) * 31u), rad + 0.02, 1.0 - rad - 0.02);
          vPhys = sampleVelocityPhys(pPhys * INV_ASPECT);
        } else if (pPhys.x < -rad * 1.2) {
          pPhys.x = 1.6 + rad * 0.8;
        }
        if (pPhys.y < rad + 0.008) {
          pPhys.y = rad + 0.008;
          vPhys.y = abs(vPhys.y) * 0.72;
        } else if (pPhys.y > 1.0 - rad - 0.008) {
          pPhys.y = 1.0 - rad - 0.008;
          vPhys.y = -abs(vPhys.y) * 0.72;
        }
      } else {
        if (pPhys.x < rad + 0.008) {
          pPhys.x = rad + 0.008;
          vPhys.x = abs(vPhys.x) * 0.78;
        } else if (pPhys.x > 1.6 - rad - 0.008) {
          pPhys.x = 1.6 - rad - 0.008;
          vPhys.x = -abs(vPhys.x) * 0.78;
        }
        if (pPhys.y < rad + 0.008) {
          pPhys.y = rad + 0.008;
          vPhys.y = abs(vPhys.y) * 0.78;
        } else if (pPhys.y > 1.0 - rad - 0.008) {
          pPhys.y = 1.0 - rad - 0.008;
          vPhys.y = -abs(vPhys.y) * 0.78;
        }
      }

      // Exact SDF obstacle & painted-wall collision
      if (hasSolid) {
        let uvTest = pPhys * INV_ASPECT;
        let s = sampleSolidUv(uvTest);
        if (s.g < rad) {
          let nLen = length(s.ba);
          if (nLen > 1e-4) {
            let nDir = s.ba / nLen;
            pPhys += nDir * (rad - s.g + 0.0015);
            let vn = dot(vPhys, nDir);
            if (vn < 0.0) {
              vPhys -= 1.76 * vn * nDir;
              let tang = vec2f(-nDir.y, nDir.x);
              b.omega += dot(vPhys, tang) * 1.4;
            }
          }
        }
      }

      b.pos = pPhys * INV_ASPECT;
      b.vel = vPhys * INV_ASPECT;
      b.spinVis = mix(b.spinVis, clamp(length(vPhys) * 1.6, 0.0, 1.0), 1.0 - exp(-dt * 8.0));
      bodiesRW[i] = b;
    }

    // Elastic pairwise ball-ball collisions (2 relaxation passes for clean stacking)
    for (var iter = 0u; iter < 2u; iter++) {
      for (var i = 0u; i < count; i++) {
        for (var j = i + 1u; j < count; j++) {
          var bi = bodiesRW[i];
          var bj = bodiesRW[j];
          let pi = bi.pos * ASPECT;
          let pj = bj.pos * ASPECT;
          let diff = pj - pi;
          let minD = bi.radius + bj.radius;
          let d2 = dot(diff, diff);
          if (d2 < minD * minD) {
            let d = max(sqrt(d2), 1e-5);
            let n = diff / d;
            let overlap = minD - d;
            let invMi = 1.0 / max(bi.mass, 0.05);
            let invMj = 1.0 / max(bj.mass, 0.05);
            let invSum = invMi + invMj;
            let corr = n * (overlap / invSum);
            bi.pos = (pi - corr * invMi) * INV_ASPECT;
            bj.pos = (pj + corr * invMj) * INV_ASPECT;

            let vi = bi.vel * ASPECT;
            let vj = bj.vel * ASPECT;
            let rv = vj - vi;
            let vn = dot(rv, n);
            if (vn < 0.0) {
              let restit = 0.84;
              let jImp = -(1.0 + restit) * vn / invSum;
              let imp = n * jImp;
              bi.vel = (vi - imp * invMi) * INV_ASPECT;
              bj.vel = (vj + imp * invMj) * INV_ASPECT;
              let tang = vec2f(-n.y, n.x);
              let vt = dot(rv, tang);
              bi.omega += vt * 0.6;
              bj.omega -= vt * 0.6;
            }
            bodiesRW[i] = bi;
            bodiesRW[j] = bj;
          }
        }
      }
    }
  } else {
    // --- Mode 2: Articulated Airfoil Vane / Weathervane ---
    var b = bodiesRW[0];
    b.pos = cfg.place.xy;
    let chord = 0.28 * sizeScale;
    b.radius = chord;
    let pivotPhys = b.pos * ASPECT;

    let dirC = vec2f(cos(b.angle), sin(b.angle));
    let dirN = vec2f(-dirC.y, dirC.x);

    var torque = 0.0;
    for (var si = 0u; si < 7u; si++) {
      let uChord = f32(si) / 6.0; // 0 = leading edge, 1 = trailing edge
      let rArm = (uChord - 0.25) * chord; // pivot at 25% chord
      let sampleUv = (pivotPhys + dirC * rArm) * INV_ASPECT;
      let vFluid = sampleVelocityPhys(sampleUv) + strokeImpulseAt(sampleUv) * 1.6;
      let vVane = dirN * (b.omega * rArm);
      let vRel = vFluid - vVane;
      let vn = dot(vRel, dirN);
      let speedRel = length(vRel);
      // Aerodynamic normal force scales with cross-flow velocity; tail has longer lever arm -> weathercock stability!
      let fNorm = vn * (1.2 + 2.2 * min(speedRel, 2.5));
      torque += rArm * fNorm;
    }

    let inertia = max(chord * chord * 0.22, 0.004);
    let alpha = torque / inertia;
    b.omega = (b.omega + alpha * dt * 1.15) * exp(-dt * 1.65);
    b.omega = clamp(b.omega, -12.0, 12.0);
    b.angle = wrapAngle(b.angle + b.omega * dt);
    b.spinVis = mix(b.spinVis, clamp(abs(b.omega) / 5.0, 0.0, 1.0), 1.0 - exp(-dt * 7.0));
    bodiesRW[0] = b;
  }
}

// Bidirectional fluid coupling: write rigid-body reaction momentum into forceTex (320x200).
// Consumed by Sillage's applyExternalForce (v += dt * extF * 32.0).
@compute @workgroup_size(8, 8)
fn writeForceField(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(forceDst);
  if (id.x >= dims.x || id.y >= dims.y) {
    return;
  }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let pPhys = uv * ASPECT;
  let rMode = u32(cfg.simCfg.z + 0.5);
  let coupling = clamp(cfg.physCfg.x, 0.0, 2.0);

  if (coupling <= 0.001) {
    textureStore(forceDst, id.xy, vec4f(0.0));
    return;
  }

  let vFluid = sampleVelocityPhys(uv);
  var forceAcc = vec2f(0.0);

  if (rMode == 0u) {
    // Turbine blades push wake momentum into the fluid
    let b = bodiesRO[0];
    let cPhys = b.pos * ASPECT;
    let rad = b.radius;
    let dCenter = length(pPhys - cPhys);
    if (dCenter < rad * 1.28) {
      let bladeHalfW = max(rad * 0.11, 0.014);
      for (var bi = 0u; bi < 6u; bi++) {
        let theta = b.angle + f32(bi) * (TAU / 6.0);
        let dirR = vec2f(cos(theta), sin(theta));
        let dirT = vec2f(-dirR.y, dirR.x);
        let segA = cPhys + dirR * (rad * 0.14);
        let segB = cPhys + dirR * rad;
        let ds = distToSegment(pPhys, segA, segB);
        let w = exp(-(ds.x * ds.x) / (bladeHalfW * bladeHalfW * 1.4));
        if (w > 0.01) {
          let rLocal = mix(rad * 0.14, rad, ds.y);
          let vBlade = dirT * (b.omega * rLocal);
          // Match fluid velocity toward moving blade + slight radial throw
          forceAcc += (vBlade - vFluid) * w * 26.0 + dirR * abs(b.omega) * rLocal * w * 2.2;
        }
      }
      // Central hub obstacle drag
      let hubR = rad * 0.18;
      if (dCenter < hubR * 1.4) {
        let hw = exp(-(dCenter * dCenter) / (hubR * hubR));
        forceAcc += (-vFluid) * hw * 18.0;
      }
    }
  } else if (rMode == 1u) {
    // 16 floating buoys leave wakes and bow waves
    for (var i = 0u; i < 16u; i++) {
      let b = bodiesRO[i];
      if (b.radius <= 0.001) {
        continue;
      }
      let cPhys = b.pos * ASPECT;
      let diff = pPhys - cPhys;
      let d2 = dot(diff, diff);
      let rCut = b.radius * 1.65;
      if (d2 < rCut * rCut) {
        let d = sqrt(d2);
        let w = exp(-(d2) / max(b.radius * b.radius * 0.85, 1e-5));
        let vBuoy = b.vel * ASPECT;
        let spinTang = select(vec2f(0.0), vec2f(-diff.y, diff.x) / max(d, 1e-4) * (b.omega * d * 0.45), d > 1e-4);
        forceAcc += (vBuoy + spinTang - vFluid) * w * 22.0;
      }
    }
  } else {
    // Articulated airfoil vane sheds vortices from trailing edge & blocks cross-flow
    let b = bodiesRO[0];
    let pivotPhys = b.pos * ASPECT;
    let chord = b.radius;
    let rel = pPhys - pivotPhys;
    if (dot(rel, rel) < chord * chord * 0.95) {
      let ca = cos(-b.angle);
      let sa = sin(-b.angle);
      let localP = vec2f(rel.x * ca - rel.y * sa, rel.x * sa + rel.y * ca);
      let af = sdAirfoil(localP, chord);
      let band = max(chord * 0.075, 0.014);
      let w = exp(-max(af.x, 0.0) * max(af.x, 0.0) / (band * band));
      if (w > 0.01) {
        let dirC = vec2f(cos(b.angle), sin(b.angle));
        let dirN = vec2f(-dirC.y, dirC.x);
        let rArm = clamp(localP.x, -0.25 * chord, 0.75 * chord);
        let vVane = dirN * (b.omega * rArm);
        forceAcc += (vVane - vFluid) * w * 28.0;
      }
    }
  }

  let outF = clamp(forceAcc * coupling, vec2f(-55.0), vec2f(55.0));
  textureStore(forceDst, id.xy, vec4f(outF, 0.0, 1.0));
}

struct VsOut {
  @builtin(position) clipPos: vec4f,
  @location(0) screenUv: vec2f,
}

@vertex
fn vsRigids(@builtin(vertex_index) vIdx: u32) -> VsOut {
  var pos = array<vec2f, 3>(
    vec2f(-1.0, -1.0),
    vec2f(3.0, -1.0),
    vec2f(-1.0, 3.0)
  );
  let p = pos[vIdx];
  var res: VsOut;
  res.clipPos = vec4f(p, 0.0, 1.0);
  res.screenUv = vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return res;
}

fn shadeMetalPbr(
  baseCol: vec3f,
  nrm: vec3f,
  lightDir: vec3f,
  rough: f32,
  metallic: f32,
  sheen: f32
) -> vec3f {
  let n = normalize(nrm);
  let l = normalize(lightDir);
  let v = vec3f(0.0, 0.0, 1.0);
  let h = normalize(l + v);
  let ndl = max(dot(n, l), 0.0);
  let ndv = max(dot(n, v), 0.001);
  let ndh = max(dot(n, h), 0.0);
  let vdh = max(dot(v, h), 0.0);

  let f0 = mix(vec3f(0.04), baseCol, metallic);
  let fresnel = f0 + (vec3f(1.0) - f0) * pow(1.0 - vdh, 5.0);
  let specPow = mix(180.0, 18.0, rough * rough);
  let specNorm = (specPow + 8.0) / 25.13274;
  let spec = fresnel * pow(ndh, specPow) * specNorm * 0.55;

  // Sky + warm bounce ambient
  let envTop = mix(vec3f(0.16, 0.22, 0.30), vec3f(0.95, 0.92, 0.88), clamp(n.y * -0.5 + 0.5, 0.0, 1.0));
  let rim = pow(1.0 - ndv, 3.2) * (0.45 + 0.55 * sheen);
  let diff = baseCol * (1.0 - metallic * 0.62) * (0.28 + 0.92 * ndl);
  let refl = mix(baseCol, vec3f(1.0, 0.98, 0.95), 0.42) * envTop * metallic * 0.72;
  return diff + refl + spec + mix(baseCol, vec3f(1.0), 0.5) * rim * 0.42;
}

@fragment
fn fsRigids(inV: VsOut) -> @location(0) vec4f {
  let aspect = max(cfg.viewCfg.x, 0.2);
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
  let shift = cfg.viewCfg.y;
  let uv = (inV.screenUv - 0.5) * scale + 0.5 + vec2f(0.0, shift);
  let pPhys = uv * ASPECT;

  let rMode = u32(cfg.simCfg.z + 0.5);
  let sunUv = vec2f(cfg.viewCfg.z, cfg.viewCfg.w);
  let sunPhys = sunUv * ASPECT;
  let toSun = sunPhys - pPhys;
  let lightDir = normalize(vec3f(toSun.x, -toSun.y, 0.85));

  // Pixel size in physical coordinates for crisp AA
  let pxPhys = max(length(dpdx(pPhys)), length(dpdy(pPhys)));
  let aa = max(pxPhys * 1.15, 0.0014);

  var col = vec3f(0.0);
  var alpha = 0.0;

  if (rMode == 0u) {
    // --- Render Mode 0: 6-Blade Wind Turbine ---
    let b = bodiesRO[0];
    let cPhys = b.pos * ASPECT;
    let rad = b.radius;
    let rel = pPhys - cPhys;
    let dCenter = length(rel);
    if (dCenter > rad * 1.25) {
      discard;
    }

    // Soft drop shadow offset away from sun
    let shOff = -normalize(toSun + vec2f(1e-4)) * 0.014;
    let relSh = rel - shOff;

    let palA = samplePalette(0.14);
    let palB = samplePalette(0.58);
    let metalTint = mix(vec3f(0.76, 0.80, 0.86), max(palA, vec3f(0.24)) * 1.25, 0.42);
    let accentTint = mix(vec3f(0.95, 0.56, 0.24), max(palB, vec3f(0.28)) * 1.32, 0.58);

    // Evaluate closest blade + shadow
    var bestD = 1e5;
    var bestLocal = vec2f(0.0);
    var bestFrac = 0.0;
    var bestShD = 1e5;

    for (var bi = 0u; bi < 6u; bi++) {
      let theta = b.angle + f32(bi) * (TAU / 6.0);
      let dirR = vec2f(cos(theta), sin(theta));
      let dirT = vec2f(-dirR.y, dirR.x);

      let rx = dot(rel, dirR);
      let ry = dot(rel, dirT);
      let frac = clamp(rx / max(rad, 1e-4), 0.0, 1.0);
      // Tapered aerodynamic blade with subtle camber curve
      let camber = sin(frac * PI) * rad * 0.042;
      let halfW = rad * (0.042 + 0.048 * sin(pow(frac, 0.65) * PI));
      let dy = ry - camber;
      let dxOut = max(0.0, max(-rx + rad * 0.08, rx - rad));
      let dBlade = length(vec2f(dxOut, max(abs(dy) - halfW, 0.0))) + min(max(abs(dy) - halfW, max(-rx + rad * 0.08, rx - rad)), 0.0);
      if (dBlade < bestD) {
        bestD = dBlade;
        bestLocal = vec2f(rx, dy / max(halfW, 1e-4));
        bestFrac = frac;
      }

      let srx = dot(relSh, dirR);
      let sry = dot(relSh, dirT) - sin(clamp(srx / max(rad, 1e-4), 0.0, 1.0) * PI) * rad * 0.042;
      let sHalfW = rad * (0.042 + 0.048 * sin(pow(clamp(srx / max(rad, 1e-4), 0.0, 1.0), 0.65) * PI));
      let sDxOut = max(0.0, max(-srx + rad * 0.08, srx - rad));
      let sDist = length(vec2f(sDxOut, max(abs(sry) - sHalfW, 0.0))) + min(max(abs(sry) - sHalfW, max(-srx + rad * 0.08, srx - rad)), 0.0);
      bestShD = min(bestShD, sDist);
    }

    let hubR = rad * 0.19;
    let dHub = dCenter - hubR;
    let dHubSh = length(relSh) - hubR;
    let dShAll = min(bestShD, dHubSh);
    let shMask = (1.0 - smoothstep(-0.003, 0.018, dShAll)) * 0.34;
    col = vec3f(0.01, 0.015, 0.025);
    alpha = shMask;

    // Blade surface
    let bladeMask = 1.0 - smoothstep(-aa, aa, bestD);
    if (bladeMask > 0.001) {
      let ridge = clamp(bestLocal.y, -1.0, 1.0);
      let nz = sqrt(max(0.06, 1.0 - ridge * ridge * 0.72));
      let nBlade = normalize(vec3f(ridge * 0.55, -0.22 * (1.0 - bestFrac), nz));
      let tipStripe = smoothstep(0.76, 0.80, bestFrac) * (1.0 - smoothstep(0.92, 0.96, bestFrac));
      let baseB = mix(metalTint, accentTint, tipStripe * 0.85);
      let litB = shadeMetalPbr(baseB, nBlade, lightDir, 0.24, 0.82, b.spinVis * bestFrac);
      col = mix(col, litB, bladeMask);
      alpha = max(alpha, bladeMask);
    }

    // Central brushed-metal hub + bolts
    let hubMask = 1.0 - smoothstep(-aa, aa, dHub);
    if (hubMask > 0.001) {
      let hNorm = rel / max(hubR, 1e-4);
      let r2 = dot(hNorm, hNorm);
      let hz = sqrt(max(0.05, 1.0 - min(r2, 0.95)));
      let nHub = normalize(vec3f(hNorm.x * 0.8, -hNorm.y * 0.8, hz));
      let ring = smoothstep(0.62, 0.68, sqrt(r2)) * (1.0 - smoothstep(0.78, 0.84, sqrt(r2)));
      let cap = 1.0 - smoothstep(0.32, 0.38, sqrt(r2));
      var hubCol = mix(metalTint * 0.78, accentTint, cap * 0.7 + ring * 0.45);
      // 6 rotating bolts on hub
      let angH = atan2(rel.y, rel.x) - b.angle;
      let boltSector = abs(fract((angH / TAU) * 6.0 + 0.5) - 0.5) * TAU / 6.0;
      let boltD = length(vec2f(sqrt(r2) - 0.52, boltSector * 0.52));
      let bolt = 1.0 - smoothstep(0.055, 0.085, boltD);
      hubCol = mix(hubCol, vec3f(0.92, 0.94, 0.98), bolt * 0.65);
      let litH = shadeMetalPbr(hubCol, nHub, lightDir, 0.18, 0.92, b.spinVis);
      col = mix(col, litH, hubMask);
      alpha = max(alpha, hubMask);
    }
  } else if (rMode == 1u) {
    // --- Render Mode 1: 16 Floating Buoys / Glossy Spheres ---
    var hitAny = false;
    var bestAlpha = 0.0;
    var bestCol = vec3f(0.0);

    for (var i = 0u; i < 16u; i++) {
      let b = bodiesRO[i];
      if (b.radius <= 0.001) {
        continue;
      }
      let cPhys = b.pos * ASPECT;
      let rel = pPhys - cPhys;
      let r = b.radius;
      if (dot(rel, rel) > r * r * 2.4) {
        continue;
      }
      hitAny = true;

      // Drop shadow
      let shOff = -normalize(toSun + vec2f(1e-4)) * (r * 0.28);
      let dSh = length(rel - shOff) - r * 0.98;
      let shMask = (1.0 - smoothstep(-r * 0.15, r * 0.45, dSh)) * 0.30;
      if (shMask > bestAlpha && bestAlpha < 0.95) {
        bestCol = mix(bestCol, vec3f(0.01, 0.015, 0.025), shMask * (1.0 - bestAlpha));
        bestAlpha = max(bestAlpha, shMask);
      }

      let d = length(rel) - r;
      let mask = 1.0 - smoothstep(-aa, aa, d);
      if (mask > 0.001) {
        let local = rel / max(r, 1e-4);
        let r2 = min(dot(local, local), 0.99);
        let nz = sqrt(max(0.02, 1.0 - r2));
        let nSph = normalize(vec3f(local.x, -local.y, nz));

        // Rotating buoy stripe pattern so spin angle is crisp and readable
        let ca = cos(-b.angle);
        let sa = sin(-b.angle);
        let rotL = vec2f(local.x * ca - local.y * sa, local.x * sa + local.y * ca);
        let band = 1.0 - smoothstep(0.14, 0.22, abs(rotL.y));
        let capDot = 1.0 - smoothstep(0.22, 0.30, length(rotL - vec2f(0.42, 0.0)));

        let palCol = samplePalette(b.hue);
        let baseB = max(palCol, vec3f(0.14, 0.16, 0.22)) * 1.24;
        let stripeCol = mix(vec3f(0.95, 0.96, 0.98), samplePalette(b.hue + 0.45) * 1.25, 0.35);
        var surfCol = mix(baseB, stripeCol, band * 0.72);
        surfCol = mix(surfCol, vec3f(0.98, 0.95, 0.86), capDot * 0.55);

        let lit = shadeMetalPbr(surfCol, nSph, lightDir, 0.16, 0.45, b.spinVis);
        bestCol = mix(bestCol, lit, mask);
        bestAlpha = max(bestAlpha, mask);
      }
    }
    if (!hitAny || bestAlpha <= 0.002) {
      discard;
    }
    col = bestCol;
    alpha = bestAlpha;
  } else {
    // --- Render Mode 2: Articulated NACA-0018 Airfoil Vane ---
    let b = bodiesRO[0];
    let pivotPhys = b.pos * ASPECT;
    let chord = b.radius;
    let rel = pPhys - pivotPhys;
    if (dot(rel, rel) > chord * chord * 0.95) {
      discard;
    }

    let ca = cos(-b.angle);
    let sa = sin(-b.angle);
    let localP = vec2f(rel.x * ca - rel.y * sa, rel.x * sa + rel.y * ca);
    let af = sdAirfoil(localP, chord);

    let shOff = -normalize(toSun + vec2f(1e-4)) * 0.015;
    let relSh = rel - shOff;
    let localSh = vec2f(relSh.x * ca - relSh.y * sa, relSh.x * sa + relSh.y * ca);
    let afSh = sdAirfoil(localSh, chord);

    let shMask = (1.0 - smoothstep(-0.004, 0.018, afSh.x)) * 0.35;
    col = vec3f(0.01, 0.015, 0.025);
    alpha = shMask;

    let palMain = samplePalette(0.22);
    let palTrim = samplePalette(0.68);
    let bodyTint = mix(vec3f(0.78, 0.82, 0.88), max(palMain, vec3f(0.22)) * 1.22, 0.45);
    let trimTint = mix(vec3f(0.96, 0.62, 0.22), max(palTrim, vec3f(0.28)) * 1.32, 0.55);

    let foilMask = 1.0 - smoothstep(-aa, aa, af.x);
    if (foilMask > 0.001) {
      let yNorm = clamp(localP.y / max(af.z, 1e-4), -1.0, 1.0);
      let nz = sqrt(max(0.08, 1.0 - yNorm * yNorm * 0.80));
      let nLocal = normalize(vec3f((af.y - 0.25) * 0.32, yNorm * 0.85, nz));
      // Rotate normal back into world space
      let cw = cos(b.angle);
      let sw = sin(b.angle);
      let nWorld = normalize(vec3f(
        nLocal.x * cw - nLocal.y * sw,
        -(nLocal.x * sw + nLocal.y * cw),
        nLocal.z
      ));

      let spineLine = 1.0 - smoothstep(0.06, 0.14, abs(yNorm));
      let tailAccent = smoothstep(0.74, 0.78, af.y);
      var baseF = mix(bodyTint, trimTint, tailAccent * 0.82);
      baseF = mix(baseF, vec3f(0.96, 0.97, 1.0), spineLine * 0.24);

      let litF = shadeMetalPbr(baseF, nWorld, lightDir, 0.20, 0.85, b.spinVis);
      col = mix(col, litF, foilMask);
      alpha = max(alpha, foilMask);
    }

    // Pivot pin hardware at local (0, 0)
    let pinR = chord * 0.068;
    let dPin = length(rel) - pinR;
    let pinMask = 1.0 - smoothstep(-aa, aa, dPin);
    if (pinMask > 0.001) {
      let pNorm = rel / max(pinR, 1e-4);
      let pz = sqrt(max(0.06, 1.0 - min(dot(pNorm, pNorm), 0.95)));
      let nPin = normalize(vec3f(pNorm.x * 0.8, -pNorm.y * 0.8, pz));
      let litPin = shadeMetalPbr(mix(trimTint, vec3f(0.95, 0.86, 0.62), 0.55), nPin, lightDir, 0.15, 0.94, 0.5);
      col = mix(col, litPin, pinMask);
      alpha = max(alpha, pinMask);
    }
  }

  if (alpha <= 0.002) {
    discard;
  }

  // Exposure + gentle saturation match
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  let sat = clamp(cfg.styleCfg.y, 0.3, 1.8);
  col = mix(vec3f(luma), col, sat) * clamp(cfg.styleCfg.x, 0.4, 2.2);
  return vec4f(max(col, vec3f(0.0)), clamp(alpha, 0.0, 1.0));
}
`;

// Where the turbine or the vane stands: where it was put, else its usual place.
function placeOf(config) {
  const usual = config.rigidsMode === 2 ? (config.tunnel ? .5 : .46) : (config.tunnel ? .56 : .5);
  return [config.rigidsX ?? usual, config.rigidsY ?? .5];
}

export async function makeRigids(device, format = "rgba16float") {
  let allocated = false;
  let enabled = false;
  let needInit = true;
  let lastMode = -1;
  let lastTunnel = -1;

  let paramBuf = null;
  let bodyBuf = null;
  let dummyStrokeBuf = null;
  let forceTex = null;
  let forceView = null;
  let sampler = null;

  let stepPipe = null;
  let forcePipe = null;
  let drawPipe = null;

  let drawBg = null;
  let stepBg = null;
  let forceBg = null;
  let lastVelView = null;
  let lastSolidView = null;
  let lastStrokeBuf = null;

  const paramData = new Float32Array(56);
  let place = [.5, .5];

  function ensureResources() {
    if (allocated) return;
    const mod = device.createShaderModule({ label: "rigidsShader", code: rigidsShader });

    stepPipe = device.createComputePipeline({
      label: "rigidsStep",
      layout: "auto",
      compute: { module: mod, entryPoint: "stepRigids" }
    });
    forcePipe = device.createComputePipeline({
      label: "rigidsForce",
      layout: "auto",
      compute: { module: mod, entryPoint: "writeForceField" }
    });
    drawPipe = device.createRenderPipeline({
      label: "rigidsDraw",
      layout: "auto",
      vertex: { module: mod, entryPoint: "vsRigids" },
      fragment: {
        module: mod,
        entryPoint: "fsRigids",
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
      label: "rigidsParams",
      size: 224,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    bodyBuf = device.createBuffer({
      label: "rigidsBodies",
      size: MAX_BODIES * 48,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    });
    dummyStrokeBuf = device.createBuffer({
      label: "rigidsDummyStrokes",
      size: 64,
      usage: GPUBufferUsage.STORAGE
    });
    forceTex = device.createTexture({
      label: "rigidsForceTex",
      size: [FORCE_W, FORCE_H],
      format: "rgba16float",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST
    });
    forceView = forceTex.createView();
    sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });

    drawBg = device.createBindGroup({
      layout: drawPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 6, resource: { buffer: bodyBuf } }
      ]
    });

    allocated = true;
    needInit = true;
  }

  function update(pass, velocityView, solidView, strokesBuffer, strokeCount, config, dt, time, reset, canvas, colors, solidActive) {
    if (!config || !config.rigidsEnabled) {
      enabled = false;
      return;
    }

    ensureResources();
    enabled = true;

    const mode = Math.max(0, Math.min(2, Math.trunc(config.rigidsMode ?? 0)));
    const tunnel = config.tunnel ? 1 : 0;
    if (reset || mode !== lastMode || tunnel !== lastTunnel) {
      needInit = true;
      lastMode = mode;
      lastTunnel = tunnel;
    }

    const effStrokes = strokesBuffer || dummyStrokeBuf;
    const effStrokeCount = strokesBuffer ? Math.max(0, Math.min(256, Math.trunc(strokeCount ?? 0))) : 0;

    if (velocityView !== lastVelView || solidView !== lastSolidView || effStrokes !== lastStrokeBuf) {
      stepBg = device.createBindGroup({
        layout: stepPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 1, resource: velocityView },
          { binding: 2, resource: solidView },
          { binding: 3, resource: sampler },
          { binding: 4, resource: { buffer: effStrokes } },
          { binding: 5, resource: { buffer: bodyBuf } }
        ]
      });
      forceBg = device.createBindGroup({
        layout: forcePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 1, resource: velocityView },
          { binding: 2, resource: solidView },
          { binding: 3, resource: sampler },
          { binding: 6, resource: { buffer: bodyBuf } },
          { binding: 7, resource: forceView }
        ]
      });
      lastVelView = velocityView;
      lastSolidView = solidView;
      lastStrokeBuf = effStrokes;
    }

    const aspect = (canvas && canvas.width && canvas.height) ? (canvas.width / canvas.height) : 1.6;
    const sy = Math.min(1, 1.6 / aspect);
    const tunnelShift = tunnel ? (1 - sy) * 0.5 : 0;
    const coupling = Math.max(0, Math.min(2, config.rigidsCoupling ?? 1.0));
    const sizeScale = Math.max(0.5, Math.min(1.8, config.rigidsSize ?? 1.0));
    const bodyCount = mode === 1 ? MAX_BODIES : 1;

    paramData.set([
      Math.max(0, Math.min(1 / 30, dt ?? 0)),
      time ?? 0,
      mode,
      needInit ? 1 : 0,

      coupling,
      sizeScale,
      bodyCount,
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
    place = placeOf(config);
    const held = mode === 1 && config.held?.key === "rigidsEnabled" ? config.held : null;
    paramData.set(held ? [...held.at, held.index + 1, 0] : [...place, 0, 0], 52);
    device.queue.writeBuffer(paramBuf, 0, paramData);

    pass.setPipeline(stepPipe);
    pass.setBindGroup(0, stepBg);
    pass.dispatchWorkgroups(1);
    needInit = false;

    pass.setPipeline(forcePipe);
    pass.setBindGroup(0, forceBg);
    pass.dispatchWorkgroups(Math.ceil(FORCE_W / 8), Math.ceil(FORCE_H / 8));
  }

  function draw(pass) {
    if (!enabled || !allocated || !drawBg) return;
    pass.setPipeline(drawPipe);
    pass.setBindGroup(0, drawBg);
    pass.draw(3);
  }

  function getForceView() {
    return (enabled && allocated) ? forceView : null;
  }

  function isActive() {
    return enabled && allocated;
  }

  // What can be picked on the canvas: [x, y, radius], radius in heights of the domain.
  async function readBodies() {
    if (!isActive()) return null;
    const raw = await readFloats(device, bodyBuf, MAX_BODIES * 48);
    // The vane is long and thin: a row of discs along it, from its nose to its tail.
    if (lastMode === 2) {
      const [x, y, , , angle, , chord] = raw;
      return Array.from({ length: 11 }, (_, i) => { const d = (i / 10 - .25) * chord; return [x + Math.cos(angle) * d / 1.6, y + Math.sin(angle) * d, .035]; });
    }
    return Array.from({ length: MAX_BODIES }, (_, i) => [raw[i * 12], raw[i * 12 + 1], raw[i * 12 + 6]]).filter(b => b[2] > 0);
  }

  // What a kept instant needs from this engine (see keepState in solver.js).
  const keep = () => isActive() ? { gpu: [bodyBuf, forceTex], memo: { lastMode, lastTunnel } } : null;
  function recall(memo) { ({ lastMode, lastTunnel } = memo); }

  // The place that a drag moves. The buoys have none: each one is held on its own.
  const getPlace = () => lastMode === 1 ? null : place;

  return { update, draw, getForceView, isActive, readBodies, getPlace, keep, recall };
}
