// Coupled Gray-Scott Reaction-Diffusion solver with 2.5D sculptural lit relief (WebGPU).
// Implements Roadmap Phase 3.1:
//   - Lazy-allocated ping-pong rgba16float fields (.r = U, .g = V, .b = V_smooth, .a = age)
//   - Organic multi-nucleus & obstacle-rim seeding (seedRd)
//   - Semi-Lagrangian MAC fluid advection + active stroke/element seeding (advectSeedRd)
//   - Isotropic 9-point Laplacian Gray-Scott integrator with Neumann solid walls (stepGrayScott)
//   - 2.5D sculptural relief rendering with Blinn-Phong + rim lighting & 8-stop palette (drawRd)

export const rdPresets = {
  coral: { feed: 0.0545, kill: 0.062 },
  mitosis: { feed: 0.0367, kill: 0.0649 },
  labyrinth: { feed: 0.029, kill: 0.057 },
  spots: { feed: 0.035, kill: 0.065 },
  waves: { feed: 0.014, kill: 0.045 }
};

import { fixedSteps } from "./contracts.js";

const qualitySpecs = {
  eco: { size: [320, 200], substeps: 6 },
  standard: { size: [640, 400], substeps: 8 },
  ultra: { size: [960, 600], substeps: 8 }
};

const defaultPalette = new Float32Array([
  0.012, 0.024, 0.102, 0,
  0.043, 0.149, 0.678, 0,
  0.000, 0.690, 0.969, 0,
  0.510, 0.988, 0.941, 0,
  1.000, 0.792, 0.271, 0,
  1.000, 0.322, 0.043, 0,
  0.620, 0.027, 0.129, 0,
  0.102, 0.024, 0.180, 0
]);

const shaderCode = `
struct RdParams {
  simCfg: vec4f,   // dt, time, feed, kill
  diffCfg: vec4f,  // du, dv, advectGain, reliefScale
  optCfg: vec4f,   // sunX, sunY, solidEnabled, strokeCount
  viewCfg: vec4f,  // canvasAspect, tunnelShift, exposure, saturation
  colors: array<vec4f, 8>,
  lifeCfg: vec4f,  // renewal (0 = the pattern sets for good), clock of the tides
}

// Exact 64-byte Stroke layout matching web/strokes.js and web/fluid.wgsl:
//   seg:   start.xy, end.xy
//   force: impulse.xy (or unit axis), chirality/swirl, radiusScale
//   style: kind (0 brush/comb, 1 vortex, 2 blackhole, 3 jet, 4 source, 5 eraser), load, hue, strength
//   tint:  pigment rgb, 1.0
struct Stroke {
  seg: vec4f,
  force: vec4f,
  style: vec4f,
  tint: vec4f,
}

@group(0) @binding(0) var<uniform> cfg: RdParams;
@group(0) @binding(1) var velocityTex: texture_2d<f32>;
@group(0) @binding(2) var rdSrc: texture_2d<f32>;
@group(0) @binding(3) var solidTex: texture_2d<f32>;
@group(0) @binding(4) var<storage, read> strokes: array<Stroke>;
@group(0) @binding(5) var rdDst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(6) var linearSampler: sampler;

const ASPECT: vec2f = vec2f(1.6, 1.0);
const BASE_RADIUS: f32 = 0.036;
const TAU: f32 = 6.28318530718;

fn hash21(p: vec2f) -> f32 {
  let q = fract(p * vec2f(123.34, 456.21));
  let d = dot(q, q + vec2f(45.32));
  return fract((q.x + d) * (q.y + d));
}

fn sampleSolid(uv: vec2f) -> vec4f {
  return textureSampleLevel(solidTex, linearSampler, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0);
}

fn isSolidUv(uv: vec2f) -> bool {
  if (cfg.optCfg.z < 0.5) {
    return false;
  }
  let s = sampleSolid(uv);
  return s.x > 0.5 || s.g <= 0.0;
}

fn sampleVelocity(uv: vec2f) -> vec2f {
  if (cfg.optCfg.z > 0.5 && sampleSolid(uv).g <= 0.0) {
    return vec2f(0.0);
  }
  let halfCell = 0.5 / vec2f(textureDimensions(velocityTex));
  let q = clamp(uv, vec2f(0.0), vec2f(1.0));
  let vx = textureSampleLevel(velocityTex, linearSampler, q - vec2f(halfCell.x, 0.0), 0.0).x;
  let vy = textureSampleLevel(velocityTex, linearSampler, q - vec2f(0.0, halfCell.y), 0.0).y;
  return vec2f(vx, vy) / vec2f(320.0, 200.0);
}

fn mapViewUv(screenUv: vec2f) -> vec2f {
  let aspect = max(cfg.viewCfg.x, 0.1);
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
  return (screenUv - 0.5) * scale + 0.5 + vec2f(0.0, cfg.viewCfg.y);
}

fn samplePalette(phase: f32) -> vec3f {
  let u = fract(phase) * 8.0;
  let idx = min(u32(u), 7u);
  return mix(cfg.colors[idx].rgb, cfg.colors[(idx + 1u) % 8u].rgb, smoothstep(0.0, 1.0, fract(u)));
}

// Slow tides: a few round zones wander over the canvas. Where one passes the pattern dissolves, then grows back.
fn tide(uv: vec2f) -> f32 {
  let t = cfg.lifeCfg.y * 0.045;
  var low = 0.0;
  for (var k = 0; k < 5; k++) {
    let f = f32(k);
    let spot = vec2f(0.5 + 0.54 * sin(t * (1.0 + 0.23 * f) + f * 2.1), 0.5 + 0.52 * sin(t * (1.31 - 0.17 * f) + f * 3.7));
    let d = (uv - spot) * ASPECT;
    let ang = atan2(d.y, d.x);
    let r = 0.115 + 0.022 * sin(3.0 * ang + f) + 0.015 * sin(5.0 * ang - 2.0 * f + t);
    low = max(low, 1.0 - smoothstep(0.7 * r, r, length(d)));
  }
  return low;
}

fn readNeighbor(coord: vec2i, dims: vec2i, centerVal: vec2f) -> vec2f {
  let clamped = clamp(coord, vec2i(0), dims - vec2i(1));
  if (cfg.optCfg.z > 0.5) {
    let nuv = (vec2f(clamped) + 0.5) / vec2f(dims);
    let s = sampleSolid(nuv);
    if (s.x > 0.5 || s.g <= 0.0) {
      return centerVal;
    }
  }
  return textureLoad(rdSrc, clamped, 0).xy;
}

// ---------------------------------------------------------------------------
// Kernel 1: Organic multi-nucleus & solid-rim seeding (bindings: 0, 3, 5, 6)
// ---------------------------------------------------------------------------
@compute @workgroup_size(8, 8)
fn seedRd(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(rdDst);
  if (any(id.xy >= dims)) {
    return;
  }

  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let solidSample = sampleSolid(uv);
  if (cfg.optCfg.z > 0.5 && (solidSample.x > 0.5 || solidSample.g <= 0.0)) {
    textureStore(rdDst, id.xy, vec4f(1.0, 0.0, 0.0, 0.0));
    return;
  }

  let q = (uv - 0.5) * ASPECT;
  let rCenter = length(q);
  let angCenter = atan2(q.y, q.x);
  let jitter = hash21(vec2f(id.xy) + vec2f(17.3, 91.7));

  // Central organic rosette nucleus with broken symmetry so coral/mitosis branch immediately.
  let centerRad = 0.052 + 0.011 * sin(5.0 * angCenter + 0.7) + 0.007 * cos(3.0 * angCenter - 1.1);
  var seedMask = 1.0 - smoothstep(centerRad * 0.55, centerRad, rCenter);

  // Ring of 8 organic seed buds around the canvas so patterns blossom across the full frame.
  for (var k = 0u; k < 8u; k++) {
    let fk = f32(k);
    let theta = fk * (TAU / 8.0) + 0.22 * sin(fk * 2.3 + 0.5);
    let rx = 0.36 + 0.05 * cos(fk * 3.1);
    let ry = 0.24 + 0.04 * sin(fk * 2.7);
    let budPos = vec2f(cos(theta) * rx, sin(theta) * ry);
    let dBud = q - budPos;
    let budAng = atan2(dBud.y, dBud.x);
    let budRad = 0.026 + 0.006 * sin(4.0 * budAng + fk * 1.9);
    let budMask = 1.0 - smoothstep(budRad * 0.45, budRad, length(dBud));
    seedMask = max(seedMask, budMask);
  }

  // Four subtle outer satellite buds for wide 16:10 composition balance.
  for (var m = 0u; m < 4u; m++) {
    let fm = f32(m);
    let sx = select(-0.58, 0.58, (m & 1u) != 0u);
    let sy = select(-0.27, 0.27, m >= 2u);
    let satPos = vec2f(sx, sy) + vec2f(0.03 * sin(fm * 2.1), 0.03 * cos(fm * 1.7));
    let satMask = 1.0 - smoothstep(0.010, 0.024, length(q - satPos));
    seedMask = max(seedMask, satMask * 0.92);
  }

  // A living pattern starts from many small buds, so that the canvas fills in a few seconds.
  if (cfg.lifeCfg.x > 0.0) {
    let grid = q / 0.135;
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let c = floor(grid) + vec2f(f32(x), f32(y));
        let r = vec2f(hash21(c + 5.3), hash21(c + 41.9));
        let d = q - (c + 0.5 + 0.8 * (r - 0.5)) * 0.135;
        let size = 0.011 + 0.010 * hash21(c + 77.1);
        seedMask = max(seedMask, 1.0 - smoothstep(0.45 * size, size, length(d * vec2f(1.0 + 0.6 * r.x, 1.0))));
      }
    }
  }

  // Gentle broken coral seeds clinging to solid obstacle boundaries when obstacles are active.
  if (cfg.optCfg.z > 0.5 && solidSample.g > 0.003 && solidSample.g < 0.024) {
    let wallAng = atan2(solidSample.a, solidSample.b);
    let cluster = smoothstep(0.25, 0.85, 0.5 + 0.5 * sin(wallAng * 9.0 + q.x * 18.0));
    let band = smoothstep(0.003, 0.009, solidSample.g) * (1.0 - smoothstep(0.014, 0.024, solidSample.g));
    seedMask = max(seedMask, band * cluster * 0.95);
  }

  // Break local symmetry with subtle organic grain inside seeded spots.
  let grain = 0.86 + 0.28 * jitter;
  let uVal = clamp(mix(1.0, 0.48, seedMask), 0.25, 1.0);
  let vVal = clamp(0.33 * seedMask * grain, 0.0, 0.52);
  let ageVal = seedMask * 0.22;
  textureStore(rdDst, id.xy, vec4f(uVal, vVal, vVal, ageVal));
}

// ---------------------------------------------------------------------------
// Kernel 2: Semi-Lagrangian fluid advection + stroke/element seeding
// (bindings: 0, 1, 2, 3, 4, 5, 6)
// ---------------------------------------------------------------------------
@compute @workgroup_size(8, 8)
fn advectSeedRd(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(rdDst);
  if (any(id.xy >= dims)) {
    return;
  }

  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  if (isSolidUv(uv)) {
    textureStore(rdDst, id.xy, vec4f(1.0, 0.0, 0.0, 0.0));
    return;
  }

  let dt = min(cfg.simCfg.x, 0.05);
  let advGain = max(cfg.diffCfg.z, 0.0);

  var state = textureLoad(rdSrc, vec2i(id.xy), 0);
  if (advGain > 0.0001 && dt > 0.0) {
    let v0 = sampleVelocity(uv);
    let midUv = clamp(uv - 0.5 * dt * advGain * v0, vec2f(0.0005), vec2f(0.9995));
    let vMid = sampleVelocity(midUv);
    let disp = dt * advGain * vMid;
    if (dot(disp, disp) > 1e-11) {
      var backUv = clamp(uv - disp, vec2f(0.0005), vec2f(0.9995));
      if (cfg.optCfg.z > 0.5) {
        let bs = sampleSolid(backUv);
        if (bs.g <= 0.002) {
          let n = bs.ba;
          let nLen = length(n);
          if (nLen > 1e-4) {
            backUv = clamp(backUv + (n / nLen) * (0.0025 - bs.g) / ASPECT, vec2f(0.0005), vec2f(0.9995));
          }
          if (sampleSolid(backUv).g <= 0.0) {
            backUv = uv;
          }
        }
      }
      state = textureSampleLevel(rdSrc, linearSampler, backUv, 0.0);
    }
  }

  var uVal = clamp(state.x, 0.0, 1.0);
  var vVal = clamp(state.y, 0.0, 1.0);
  var vSm = clamp(state.z, 0.0, 1.0);
  var ageVal = clamp(state.w, 0.0, 1.0);

  let count = u32(cfg.optCfg.w + 0.5);
  for (var idx = 0u; idx < count; idx++) {
    let s = strokes[idx];
    let kind = u32(s.style.x + 0.5);

    if (kind == 0u) {
      // Brush, comb tines, multi-touch and symmetric copies.
      let r = max(BASE_RADIUS * max(s.force.w, 0.25), 0.0075);
      let path = (s.seg.zw - s.seg.xy) * ASPECT;
      let rel = (uv - s.seg.xy) * ASPECT;
      let segLen2 = dot(path, path);
      let proj = clamp(dot(rel, path) / max(segLen2, 1e-6), 0.0, 1.0);
      let d = length(rel - path * proj);
      let q = d / r;
      let g = exp(-1.55 * q * q);
      if (g > 0.02) {
        let load = max(s.style.y, 0.25);
        let grain = 0.88 + 0.24 * hash21(uv * 211.0 + vec2f(cfg.simCfg.y * 2.7, f32(idx) * 3.1));
        // 0.605 per 60 Hz frame: the same time under the brush leaves the same dose at any frame rate.
        let strength = 1.0 - pow(1.0 - clamp(g * load * 0.605, 0.0, 0.88), dt * 60.0);
        let goalV = clamp(0.36 * grain, 0.22, 0.50);
        vVal = max(vVal, mix(vVal, goalV, strength));
        uVal = min(uVal, mix(uVal, 0.46, strength * 0.85));
        vSm = max(vSm, mix(vSm, vVal, 0.35 * strength));
      }
    } else if (kind == 2u) {
      // Black hole: swallows chemical V and restores U.
      let d = (uv - s.seg.xy) * ASPECT;
      let r = max(BASE_RADIUS * max(s.force.w, 0.5) * 0.85, 0.015);
      let f = exp(-dot(d, d) / (r * r));
      if (f > 0.01) {
        let keep = exp(-dt * max(s.style.w, 0.5) * 6.5 * f);
        vVal *= keep;
        vSm *= keep;
        uVal = mix(1.0, uVal, keep);
        ageVal *= keep;
      }
    } else if (kind == 3u) {
      // Persistent jet: elongated directional chemical plume.
      let d = (uv - s.seg.xy) * ASPECT;
      let r = max(BASE_RADIUS * max(s.force.w, 0.5) * 0.58, 0.012);
      let along = dot(d, s.force.xy);
      let across = dot(d, vec2f(-s.force.y, s.force.x));
      let tAlong = (along - 0.65 * r) / (1.35 * r);
      let tAcross = across / (0.45 * r);
      let f = exp(-(tAlong * tAlong + tAcross * tAcross));
      if (f > 0.02) {
        let grain = 0.88 + 0.24 * hash21(uv * 193.0 + vec2f(cfg.simCfg.y * 4.3, f32(idx)));
        let strength = clamp(f * max(s.style.y, 0.4) * max(s.style.w, 0.3) * dt * 4.2, 0.0, 0.72);
        vVal = max(vVal, mix(vVal, clamp(0.35 * grain, 0.22, 0.48), strength));
        uVal = min(uVal, mix(uVal, 0.48, strength * 0.80));
      }
    } else if (kind == 4u) {
      // Persistent source: radial chemical emitter.
      let d = (uv - s.seg.xy) * ASPECT;
      let r = max(BASE_RADIUS * max(s.force.w, 0.5) * 0.55, 0.012);
      let f = exp(-dot(d, d) / (r * r));
      if (f > 0.02) {
        let grain = 0.88 + 0.24 * hash21(uv * 179.0 + vec2f(cfg.simCfg.y * 3.7, f32(idx)));
        let strength = clamp(f * max(s.style.y, 0.4) * max(s.style.w, 0.3) * dt * 5.0, 0.0, 0.75);
        vVal = max(vVal, mix(vVal, clamp(0.36 * grain, 0.22, 0.48), strength));
        uVal = min(uVal, mix(uVal, 0.48, strength * 0.80));
      }
    } else if (kind == 5u) {
      // Eraser: clears chemical V back to clean U = 1 substrate.
      let r = max(BASE_RADIUS * max(s.force.w, 0.5), 0.016);
      let path = (s.seg.zw - s.seg.xy) * ASPECT;
      let rel = (uv - s.seg.xy) * ASPECT;
      let segLen2 = dot(path, path);
      let proj = clamp(dot(rel, path) / max(segLen2, 1e-6), 0.0, 1.0);
      let d = length(rel - path * proj);
      let q = d / r;
      let g = exp(-1.2 * q * q);
      if (g > 0.01) {
        let keep = exp(-dt * max(s.style.w, 1.0) * 32.0 * g);
        vVal *= keep;
        vSm *= keep;
        uVal = mix(1.0, uVal, keep);
        ageVal *= keep;
      }
    }
  }

  textureStore(rdDst, id.xy, vec4f(uVal, vVal, vSm, ageVal));
}

// ---------------------------------------------------------------------------
// Kernel 3: Isotropic 9-point Gray-Scott reaction-diffusion substep
// (bindings: 0, 2, 3, 5, 6)
// ---------------------------------------------------------------------------
@compute @workgroup_size(8, 8)
fn stepGrayScott(@builtin(global_invocation_id) id: vec3u) {
  let dims = vec2i(textureDimensions(rdDst));
  if (any(id.xy >= vec2u(dims))) {
    return;
  }

  let p = vec2i(id.xy);
  let uv = (vec2f(p) + 0.5) / vec2f(dims);
  if (isSolidUv(uv)) {
    textureStore(rdDst, id.xy, vec4f(1.0, 0.0, 0.0, 0.0));
    return;
  }

  let cur = textureLoad(rdSrc, p, 0);
  let u = cur.x;
  let v = cur.y;
  let vSm = cur.z;
  let agePrev = cur.w;
  let center = vec2f(u, v);

  // Isotropic 9-point Laplacian (0.05 corners, 0.20 orthogonal, -1.0 center)
  // with zero-flux Neumann boundary across solid cells and domain edges.
  let cN  = readNeighbor(p + vec2i( 0, -1), dims, center);
  let cS  = readNeighbor(p + vec2i( 0,  1), dims, center);
  let cW  = readNeighbor(p + vec2i(-1,  0), dims, center);
  let cE  = readNeighbor(p + vec2i( 1,  0), dims, center);
  let cNW = readNeighbor(p + vec2i(-1, -1), dims, center);
  let cNE = readNeighbor(p + vec2i( 1, -1), dims, center);
  let cSW = readNeighbor(p + vec2i(-1,  1), dims, center);
  let cSE = readNeighbor(p + vec2i( 1,  1), dims, center);

  let lap = 0.20 * (cN + cS + cW + cE)
          + 0.05 * (cNW + cNE + cSW + cSE)
          - center;

  let feed = cfg.simCfg.z;
  var kill = cfg.simCfg.w;
  if (cfg.lifeCfg.x > 0.0) { kill += 0.010 * cfg.lifeCfg.x * tide(uv); }
  let du = cfg.diffCfg.x;
  let dv = cfg.diffCfg.y;

  // Bounded explicit Euler step: guarantees subDt * max(du, dv) <= 0.95 (no checkerboard instability).
  let maxDiff = max(max(du, dv), 0.1);
  // The step is fixed: the frame rate only changes how many of them a frame runs.
  let subDt = min(58.0 / 60.0, 0.95 / maxDiff);

  let uvv = u * v * v;
  let dU = du * lap.x - uvv + feed * (1.0 - u);
  let dV = dv * lap.y + uvv - (feed + kill) * v;

  let nextU = clamp(u + subDt * dU, 0.0, 1.0);
  let nextV = clamp(v + subDt * dV, 0.0, 1.0);

  // Smooth exponential temporal + micro-spatial filtering into .b (V_smooth) for silky 2.5D normals.
  let nbrAvgV = 0.20 * (cN.y + cS.y + cW.y + cE.y)
              + 0.05 * (cNW.y + cNE.y + cSW.y + cSE.y);
  let blendedV = mix(nextV, nbrAvgV, 0.14);
  let nextVSmooth = clamp(mix(vSm, blendedV, 0.34), 0.0, 1.0);

  // Age tracks pattern maturity (0 at freshly sprouting tips -> 1 on mature coral ridges).
  let presence = smoothstep(0.06, 0.18, nextV);
  let nextAge = clamp(mix(agePrev * 0.985, min(1.0, agePrev + 0.008 * subDt), presence), 0.0, 1.0);

  textureStore(rdDst, id.xy, vec4f(nextU, nextV, nextVSmooth, nextAge));
}

// ---------------------------------------------------------------------------
// Render Pipeline: Fullscreen 2.5D Sculptural Lit Relief (bindings: 0, 2, 3, 6)
// ---------------------------------------------------------------------------
struct RdVert {
  @builtin(position) clipPos: vec4f,
  @location(0) screenUv: vec2f,
}

@vertex
fn rdVertex(@builtin(vertex_index) vIdx: u32) -> RdVert {
  let p = vec2f(f32((vIdx << 1u) & 2u), f32(vIdx & 2u));
  return RdVert(vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), p);
}

@fragment
fn rdFragment(fragIn: RdVert) -> @location(0) vec4f {
  let uv = mapViewUv(fragIn.screenUv);
  let solidSample = sampleSolid(uv);
  let solidAa = max(fwidth(solidSample.g), 0.002);

  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4f(0.0);
  }

  let sampleCenter = textureSampleLevel(rdSrc, linearSampler, uv, 0.0);
  let vs = sampleCenter.z;
  let ageVal = sampleCenter.w;

  // Smooth fade to 0 where V_smooth < 0.04 so patterns composite cleanly over Sillage's fluid.
  var alpha = smoothstep(0.04, 0.16, vs);
  if (cfg.optCfg.z > 0.5) {
    alpha *= smoothstep(-solidAa * 0.5, solidAa * 1.2, solidSample.g);
  }
  // A living pattern stands on a sea bed: dark, lit by the sun, under the shadow of the branches.
  let living = cfg.lifeCfg.x > 0.0;
  var bed = vec3f(0.0);
  if (living) {
    let sunWay = (mapViewUv(cfg.optCfg.xy) - uv) * ASPECT;
    let toward = sunWay / max(length(sunWay), 0.05) / ASPECT;
    var shadow = 0.0;
    for (var k = 1; k <= 5; k++) {
      shadow = max(shadow, textureSampleLevel(rdSrc, linearSampler, uv + toward * 0.0042 * f32(k), 0.0).z * (1.15 - 0.17 * f32(k)));
    }
    let glow = exp(-1.7 * dot(sunWay, sunWay));
    let sand = 0.85 + 0.30 * hash21(floor(uv * vec2f(1120.0, 700.0)));
    bed = (samplePalette(0.13) * 0.20 + samplePalette(0.30) * 0.16) * (0.30 + 0.95 * glow) * sand * (1.0 - 0.80 * smoothstep(0.05, 0.28, shadow));
    if (cfg.optCfg.z > 0.5) { bed *= smoothstep(-solidAa * 0.5, solidAa * 1.2, solidSample.g); }
  }
  if (alpha <= 0.002) {
    return vec4f(bed * cfg.viewCfg.z, select(0.0, 1.0, living));
  }

  // 3x3 Sobel gradient of V_smooth for smooth, staircase-free 2.5D sculptural normals.
  let texel = 1.0 / vec2f(textureDimensions(rdSrc));
  let stepUv = texel * 1.15;
  let uvMin = vec2f(0.0);
  let uvMax = vec2f(1.0);

  let vL  = textureSampleLevel(rdSrc, linearSampler, clamp(uv + vec2f(-stepUv.x,  0.0),      uvMin, uvMax), 0.0).z;
  let vR  = textureSampleLevel(rdSrc, linearSampler, clamp(uv + vec2f( stepUv.x,  0.0),      uvMin, uvMax), 0.0).z;
  let vT  = textureSampleLevel(rdSrc, linearSampler, clamp(uv + vec2f( 0.0,      -stepUv.y), uvMin, uvMax), 0.0).z;
  let vB  = textureSampleLevel(rdSrc, linearSampler, clamp(uv + vec2f( 0.0,       stepUv.y), uvMin, uvMax), 0.0).z;
  let vTL = textureSampleLevel(rdSrc, linearSampler, clamp(uv + vec2f(-stepUv.x, -stepUv.y), uvMin, uvMax), 0.0).z;
  let vTR = textureSampleLevel(rdSrc, linearSampler, clamp(uv + vec2f( stepUv.x, -stepUv.y), uvMin, uvMax), 0.0).z;
  let vBL = textureSampleLevel(rdSrc, linearSampler, clamp(uv + vec2f(-stepUv.x,  stepUv.y), uvMin, uvMax), 0.0).z;
  let vBR = textureSampleLevel(rdSrc, linearSampler, clamp(uv + vec2f( stepUv.x,  stepUv.y), uvMin, uvMax), 0.0).z;

  let gx = (vTR + 2.0 * vR + vBR - vTL - 2.0 * vL - vBL) * 0.25;
  let gy = (vBL + 2.0 * vB + vBR - vTL - 2.0 * vT - vTR) * 0.25;

  let nbrAvg = 0.16 * (vL + vR + vT + vB) + 0.09 * (vTL + vTR + vBL + vBR);
  let ridgeCurv = clamp((vs - nbrAvg) * 14.0, -1.0, 1.0);

  let relief = max(cfg.diffCfg.w, 0.0);
  let slopeGain = 9.5 * relief;
  let normal = normalize(vec3f(-gx * slopeGain, -gy * slopeGain, 1.0));

  // Movable sun light direction in aspect-corrected domain space.
  let sunUv = mapViewUv(vec2f(cfg.optCfg.x, cfg.optCfg.y));
  let toSun = (sunUv - uv) * ASPECT;
  let lightDir = normalize(vec3f(toSun, 0.52));
  let halfVec = normalize(lightDir + vec3f(0.0, 0.0, 1.0));

  let ndl = max(dot(normal, lightDir), 0.0);
  let wrapDiff = clamp((dot(normal, lightDir) + 0.26) / 1.26, 0.0, 1.0);
  let spec = pow(max(dot(normal, halfVec), 0.0), 42.0) * (0.45 + 0.55 * relief);

  // Crisp Fresnel rim specular along steep sculpted Turing flanks facing the sun.
  let rimFresnel = pow(1.0 - clamp(normal.z, 0.0, 1.0), 2.15);
  let rimSpec = rimFresnel * (0.35 + 0.65 * wrapDiff) * (0.55 + 0.45 * relief);

  // Deep shadowed crevices + bright sculpted coral ridges mapped through the 8-stop palette.
  let ridgeHeight = smoothstep(0.04, 0.42, vs);
  let creviceAo = mix(0.24, 1.0, smoothstep(-0.35, 0.35, ridgeCurv) * 0.55 + ridgeHeight * 0.45);

  // Living colonies: wide patches of their own shade, and young tips paler than old branches.
  let patchShade = cfg.lifeCfg.x * (0.10 * sin(uv.x * 5.1 + 1.7 * sin(uv.y * 3.3 + 0.6)) + 0.13 * (0.5 - ageVal));
  let palPhase = clamp(0.10 + 0.54 * ridgeHeight + 0.14 * ageVal + 0.08 * ridgeCurv + patchShade, 0.0, 0.92);
  let baseTone = samplePalette(palPhase);
  let crestTone = samplePalette(palPhase + 0.14);
  let creviceTone = baseTone * 0.22;

  let bodyCol = mix(creviceTone, baseTone, creviceAo);
  let crestLift = smoothstep(0.22, 0.85, ridgeHeight + 0.35 * ridgeCurv);
  let keySpecTint = mix(vec3f(1.0, 0.96, 0.90), crestTone * 1.35 + vec3f(0.22), 0.35);
  let rimSpecTint = mix(crestTone, vec3f(0.95, 0.97, 1.0), 0.45);

  var col = bodyCol * (0.26 + 0.94 * wrapDiff)
          + crestTone * (0.24 * crestLift * (0.38 + 0.62 * ndl))
          + keySpecTint * (spec * 0.78)
          + rimSpecTint * (rimSpec * 0.52);

  // Apply saturation and exposure grading matching Sillage's HDR scene space.
  let luma = dot(col, vec3f(0.24, 0.57, 0.19));
  col = mix(vec3f(luma), col, cfg.viewCfg.w) * cfg.viewCfg.z;
  col = max(col, vec3f(0.0));

  if (living) { return vec4f(mix(bed * cfg.viewCfg.z, col, alpha), 1.0); }
  return vec4f(col, alpha);
}
`;

function writeShiftedPalette(dst, src, phaseTurns) {
  const palette = (src && src.length >= 32) ? src : defaultPalette;
  const shift = ((phaseTurns % 1) + 1) % 1;
  if (shift < 1e-5 || shift > 1 - 1e-5) {
    for (let i = 0; i < 32; i++) dst[16 + i] = palette[i];
    return;
  }
  for (let k = 0; k < 8; k++) {
    const pos = ((k / 8 + shift) % 1) * 8;
    const i0 = Math.floor(pos) & 7;
    const i1 = (i0 + 1) & 7;
    const t = pos - Math.floor(pos);
    const s = t * t * (3 - 2 * t);
    const o0 = i0 * 4;
    const o1 = i1 * 4;
    const d = 16 + k * 4;
    dst[d]     = palette[o0]     + (palette[o1]     - palette[o0])     * s;
    dst[d + 1] = palette[o0 + 1] + (palette[o1 + 1] - palette[o0 + 1]) * s;
    dst[d + 2] = palette[o0 + 2] + (palette[o1 + 2] - palette[o0 + 2]) * s;
    dst[d + 3] = 0;
  }
}

export async function makeReactionDiffusion(device, format = "rgba16float") {
  const shader = device.createShaderModule({ label: "Réaction-Diffusion Gray-Scott", code: shaderCode });
  const diag = await shader.getCompilationInfo();
  const errs = diag.messages.filter(m => m.type === "error");
  if (errs.length) {
    throw Error("reaction-diffusion.wgsl: " + errs.map(e => e.lineNum + " " + e.message).join("\n"));
  }

  const blend = {
    color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }
  };

  const [seedPipeline, advectPipeline, stepPipeline, drawPipeline] = await Promise.all([
    device.createComputePipelineAsync({
      label: "seedRd",
      layout: "auto",
      compute: { module: shader, entryPoint: "seedRd" }
    }),
    device.createComputePipelineAsync({
      label: "advectSeedRd",
      layout: "auto",
      compute: { module: shader, entryPoint: "advectSeedRd" }
    }),
    device.createComputePipelineAsync({
      label: "stepGrayScott",
      layout: "auto",
      compute: { module: shader, entryPoint: "stepGrayScott" }
    }),
    device.createRenderPipelineAsync({
      label: "drawRd",
      layout: "auto",
      vertex: { module: shader, entryPoint: "rdVertex" },
      fragment: { module: shader, entryPoint: "rdFragment", targets: [{ format, blend }] },
      primitive: { topology: "triangle-list" }
    })
  ]);

  const uniformData = new Float32Array(52);

  // Lazily allocated GPU resources (zero VRAM while !config.rdEnabled).
  let paramsBuffer = null;
  let sampler = null;
  let fallbackTex = null;
  let fallbackView = null;
  let fallbackStrokeBuf = null;
  let rdTex = [null, null];
  let rdViews = [null, null];
  let gridSize = [0, 0];

  // Cached bind groups.
  let seedGroup = null;
  let stepGroups = [null, null];
  let drawGroups = [null, null];
  let advectGroups = new WeakMap();

  let lastSolid = null;
  let lastStrokesBuf = null;
  let ping = 0;
  let enabled = false;
  let needsSeed = true;
  let owedSteps = 0;
  let stepCount = 0; // since the pattern was seeded

  function clearBindGroups() {
    seedGroup = null;
    stepGroups = [null, null];
    drawGroups = [null, null];
    advectGroups = new WeakMap();
  }

  function ensureResources(size) {
    if (!paramsBuffer) {
      paramsBuffer = device.createBuffer({
        label: "rdParams",
        size: 208,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
      sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });
    }
    if (rdTex[0] && gridSize[0] === size[0] && gridSize[1] === size[1]) {
      return;
    }
    for (let i = 0; i < 2; i++) {
      if (rdTex[i]) rdTex[i].destroy();
      rdTex[i] = device.createTexture({
        label: "rd" + i,
        size,
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST
      });
      rdViews[i] = rdTex[i].createView();
    }
    gridSize = [size[0], size[1]];
    ping = 0;
    needsSeed = true;
    clearBindGroups();
  }

  function ensureFallbackTex() {
    if (!fallbackTex) {
      fallbackTex = device.createTexture({
        label: "rdFallbackTex",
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
        label: "rdFallbackStrokes",
        size: 64,
        usage: GPUBufferUsage.STORAGE
      });
    }
    return fallbackStrokeBuf;
  }

  function getSeedGroup(solidRes) {
    if (!seedGroup) {
      seedGroup = device.createBindGroup({
        layout: seedPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 3, resource: solidRes },
          { binding: 5, resource: rdViews[0] },
          { binding: 6, resource: sampler }
        ]
      });
    }
    return seedGroup;
  }

  function getAdvectGroup(velRes, solidRes, strokeBuf, srcIdx) {
    let pair = advectGroups.get(velRes);
    if (!pair) {
      pair = [null, null];
      advectGroups.set(velRes, pair);
    }
    if (!pair[srcIdx]) {
      pair[srcIdx] = device.createBindGroup({
        layout: advectPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 1, resource: velRes },
          { binding: 2, resource: rdViews[srcIdx] },
          { binding: 3, resource: solidRes },
          { binding: 4, resource: { buffer: strokeBuf } },
          { binding: 5, resource: rdViews[1 - srcIdx] },
          { binding: 6, resource: sampler }
        ]
      });
    }
    return pair[srcIdx];
  }

  function getStepGroup(solidRes, srcIdx) {
    if (!stepGroups[srcIdx]) {
      stepGroups[srcIdx] = device.createBindGroup({
        layout: stepPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: rdViews[srcIdx] },
          { binding: 3, resource: solidRes },
          { binding: 5, resource: rdViews[1 - srcIdx] },
          { binding: 6, resource: sampler }
        ]
      });
    }
    return stepGroups[srcIdx];
  }

  function getDrawGroup(solidRes, srcIdx) {
    if (!drawGroups[srcIdx]) {
      drawGroups[srcIdx] = device.createBindGroup({
        layout: drawPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: rdViews[srcIdx] },
          { binding: 3, resource: solidRes },
          { binding: 6, resource: sampler }
        ]
      });
    }
    return drawGroups[srcIdx];
  }

  function update(pass, velocityView, solidView, strokesBuffer, strokeCount, config, dt, time, reset, canvas, colors, solidActive) {
    if (!config || !config.rdEnabled) {
      enabled = false;
      return;
    }

    enabled = true;
    const spec = qualitySpecs[config.quality] ?? qualitySpecs.standard;
    ensureResources(spec.size);

    const solidRes = solidView ?? ensureFallbackTex();
    const velRes = velocityView ?? ensureFallbackTex();
    const rawStrokeBuf = strokesBuffer?.buffer ?? strokesBuffer;
    const strokeBuf = rawStrokeBuf ?? ensureFallbackStrokes();
    const activeStrokeCount = rawStrokeBuf ? Math.max(0, Math.min(256, Math.floor(strokeCount ?? 0))) : 0;

    if (solidRes !== lastSolid) {
      lastSolid = solidRes;
      clearBindGroups();
    }
    if (strokeBuf !== lastStrokesBuf) {
      lastStrokesBuf = strokeBuf;
      advectGroups = new WeakMap();
    }

    const preset = rdPresets[config.rdPreset] ?? rdPresets.coral;
    const feed = config.rdFeed ?? preset.feed;
    const kill = config.rdKill ?? preset.kill;
    const du = config.rdDu ?? 0.95;
    const dv = config.rdDv ?? 0.475;
    const advectGain = config.rdAdvect ?? 0.85;
    const reliefScale = config.rdRelief ?? 1.0;

    const sunX = config.sunX ?? 0.50;
    const sunY = config.sunY ?? 0.27;
    const canvasAspect = (canvas && canvas.height > 0) ? (canvas.width / canvas.height) : 1.6;
    const scaleY = Math.min(1.0, 1.6 / Math.max(canvasAspect, 0.1));
    const tunnelShift = config.tunnel ? (1.0 - scaleY) * 0.5 : 0.0;
    const exposure = config.exposure ?? 1.0;
    const saturation = config.saturation ?? 1.0;

    uniformData.set([
      dt, time, feed, kill,
      du, dv, advectGain, reliefScale,
      sunX, sunY, solidActive ? 1.0 : 0.0, activeStrokeCount,
      canvasAspect, tunnelShift, exposure, saturation
    ], 0);
    writeShiftedPalette(uniformData, colors, (config.phase ?? 0) / 360);
    // The tides move every 1/30 s of computed steps, not with the frames: the same pattern at any frame rate.
    if (needsSeed || reset) stepCount = 0;
    const beat = spec.substeps * 2;
    uniformData[48] = config.rdLife ?? 0;
    uniformData[49] = Math.floor(stepCount / beat) / 30;
    device.queue.writeBuffer(paramsBuffer, 0, uniformData);

    // Ensure the render bind group is prepared for whichever ping-pong slice finishes on top.
    const wgX = Math.ceil(gridSize[0] / 8);
    const wgY = Math.ceil(gridSize[1] / 8);

    if (needsSeed || reset) {
      pass.setPipeline(seedPipeline);
      pass.setBindGroup(0, getSeedGroup(solidRes));
      pass.dispatchWorkgroups(wgX, wgY);
      ping = 0;
      owedSteps = 0;
      needsSeed = false;
    }

    if (dt > 0) {
      // 1 pass/frame: semi-Lagrangian fluid advection + active stroke/element seeding.
      pass.setPipeline(advectPipeline);
      pass.setBindGroup(0, getAdvectGroup(velRes, solidRes, strokeBuf, ping));
      pass.dispatchWorkgroups(wgX, wgY);
      ping = 1 - ping;

      // Gray-Scott substeps ping-ponging rd0 <-> rd1: 6 (eco) or 8 (standard/ultra) per 60 Hz frame,
      // up to twice that for a 30 Hz frame. Below 30 Hz the pattern slows down instead of the machine.
      const due = fixedSteps(owedSteps, dt, spec.substeps * 60, spec.substeps * 2);
      owedSteps = due.owed;
      stepCount += due.steps;
      pass.setPipeline(stepPipeline);
      for (let s = 0; s < due.steps; s++) {
        pass.setBindGroup(0, getStepGroup(solidRes, ping));
        pass.dispatchWorkgroups(wgX, wgY);
        ping = 1 - ping;
      }
    }

    // Prepare draw bind group for the active slice while solidRes is guaranteed current.
    getDrawGroup(solidRes, ping);
  }

  function draw(pass) {
    if (!enabled || !rdTex[0] || !drawGroups[ping]) {
      return;
    }
    pass.setPipeline(drawPipeline);
    pass.setBindGroup(0, drawGroups[ping]);
    pass.draw(3);
  }

  function isActive() {
    return enabled && !!rdTex[0];
  }

  function getOutputView() {
    return enabled && rdViews[ping] ? rdViews[ping] : null;
  }

  // What a kept instant needs from this engine (see keepState in solver.js).
  const keep = () => isActive() ? { gpu: [rdTex[ping]], memo: { owedSteps, stepCount } } : null;
  function recall(memo) { ({ owedSteps, stepCount = 0 } = memo); }

  return { update, draw, isActive, getOutputView, keep, recall };
}
