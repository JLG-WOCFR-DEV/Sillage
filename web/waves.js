// 2D Acoustic Wave Equation, Young's Slits Interference & Chladni Cymatics Engine (WebGPU).
// Strictly lazy-allocated: when !config.wavesEnabled, allocates zero GPU buffers/textures,
// emits zero dispatches, and isActive() returns false.

import { fixedSteps } from "./contracts.js";

const WAVE_W = 320;
const WAVE_H = 200;
const GRAIN_COUNT = 32768;
// The wave always advances at this rate, whatever the screen: its wavelength depends on it.
const STEP_RATE = 120;
const MAX_STEPS = 4;

// Default 8-stop oceanic-gold palette (8 x vec4f) used if caller omits colors.
const defaultColors = new Float32Array([
  0.02, 0.05, 0.16, 1,
  0.04, 0.22, 0.48, 1,
  0.06, 0.56, 0.72, 1,
  0.28, 0.84, 0.82, 1,
  0.86, 0.92, 0.62, 1,
  0.98, 0.74, 0.28, 1,
  0.94, 0.42, 0.18, 1,
  0.14, 0.08, 0.26, 1
]);

const shaderCode = `
struct WaveParams {
  simCfg: vec4f,   // dt, time, wavesFreq, wavesDamping
  modeCfg: vec4f,  // wavesMode (0|1), chladniM, chladniN, solidActive (0|1)
  gridCfg: vec4f,  // gridW (320), gridH (200), grainCount (32768), resetFlag (0|1)
  viewCfg: vec4f,  // canvasW, canvasH, canvasAspect, tunnelShift
  optCfg: vec4f,   // sunX, sunY, strokeCount, substepFrac
  lookCfg: vec4f,  // exposure, saturation, phaseShift, opacity
  colors: array<vec4f, 8>,
}

// Exact 64-byte Stroke layout matching web/strokes.js & web/fluid.wgsl.
struct Stroke {
  seg: vec4f,
  force: vec4f,
  style: vec4f,
  tint: vec4f,
}

// 32-byte Chladni sand grain record.
struct ChladniGrain {
  pos: vec2f,
  vel: vec2f,
  jitter: f32,
  size: f32,
  hue: f32,
  settled: f32,
}

@group(0) @binding(0) var<uniform> cfg: WaveParams;
@group(0) @binding(1) var velocityTex: texture_2d<f32>;
@group(0) @binding(2) var waveSrc: texture_2d<f32>;
@group(0) @binding(3) var solidTex: texture_2d<f32>;
@group(0) @binding(4) var linSampler: sampler;
@group(0) @binding(5) var<storage, read> strokesBuf: array<Stroke>;
@group(0) @binding(6) var waveDst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var<storage, read_write> grainsRW: array<ChladniGrain>;
@group(0) @binding(8) var<storage, read> grainsRO: array<ChladniGrain>;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;
const ASPECT: vec2f = vec2f(1.6, 1.0);
const WAVE_C2: f32 = 0.22;

fn hash1u(i: u32) -> f32 {
  var x = i;
  x = (x ^ (x >> 16u)) * 0x7feb352du;
  x = (x ^ (x >> 15u)) * 0x846ca68bu;
  return f32(x ^ (x >> 16u)) / 4294967296.0;
}

fn sampleSolid(uv: vec2f) -> vec4f {
  return textureSampleLevel(solidTex, linSampler, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0);
}

fn isSolidUv(uv: vec2f) -> bool {
  if (cfg.modeCfg.w < 0.5) {
    return false;
  }
  let s = sampleSolid(uv);
  return s.x > 0.5 || s.g <= 0.0;
}

// MAC staggered velocity sampling in normalized UV/sec.
fn sampleVelocity(uv: vec2f) -> vec2f {
  if (cfg.modeCfg.w > 0.5 && sampleSolid(uv).g <= 0.0) {
    return vec2f(0.0);
  }
  let halfCell = 0.5 / vec2f(textureDimensions(velocityTex));
  let q = clamp(uv, vec2f(0.0), vec2f(1.0));
  let vx = textureSampleLevel(velocityTex, linSampler, q - vec2f(halfCell.x, 0.0), 0.0).x;
  let vy = textureSampleLevel(velocityTex, linSampler, q - vec2f(0.0, halfCell.y), 0.0).y;
  return vec2f(vx, vy) / vec2f(320.0, 200.0);
}

fn mapViewUv(screenUv: vec2f) -> vec2f {
  let aspect = max(cfg.viewCfg.z, 0.1);
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
  return (screenUv - 0.5) * scale + 0.5 + vec2f(0.0, cfg.viewCfg.w);
}

fn samplePalette(phase: f32) -> vec3f {
  let u = fract(phase) * 8.0;
  let idx = min(u32(u), 7u);
  return mix(cfg.colors[idx].rgb, cfg.colors[(idx + 1u) % 8u].rgb, smoothstep(0.0, 1.0, fract(u)));
}

// Chladni plate standing-wave field F(x, y) on centered plate coordinates.
// Switches to symmetric '+' mode when m == n so nodal lines never vanish.
fn chladniField(uv: vec2f) -> f32 {
  let m = clamp(cfg.modeCfg.y, 1.0, 9.0);
  let n = clamp(cfg.modeCfg.z, 1.0, 9.0);
  let px = (uv.x - 0.5) * 2.0;
  let py = (uv.y - 0.5) * 2.0;
  let a = cos(n * PI * px) * cos(m * PI * py);
  let b = cos(m * PI * px) * cos(n * PI * py);
  if (abs(m - n) < 0.05) {
    return 0.5 * (a + b);
  }
  return 0.5 * (a - b);
}

fn chladniGrad(uv: vec2f) -> vec2f {
  let eps = 0.0025;
  let fx = chladniField(uv + vec2f(eps, 0.0)) - chladniField(uv - vec2f(eps, 0.0));
  let fy = chladniField(uv + vec2f(0.0, eps)) - chladniField(uv - vec2f(0.0, eps));
  return vec2f(fx, fy) / (2.0 * eps);
}

// Height now, and one step before.
fn loadWaveHeight(coord: vec2i, dims: vec2i) -> vec2f {
  let c = clamp(coord, vec2i(0), dims - vec2i(1));
  if (cfg.modeCfg.w > 0.5) {
    let nuv = (vec2f(c) + 0.5) / vec2f(dims);
    let s = sampleSolid(nuv);
    if (s.x > 0.5 || s.g <= 0.0) {
      return vec2f(0.0);
    }
  }
  return textureLoad(waveSrc, c, 0).xy;
}

// ---------------------------------------------------------------------------
// Kernel 1: Clear wave field (bindings: 0, 6)
// ---------------------------------------------------------------------------
@compute @workgroup_size(8, 8)
fn resetWaves(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(waveDst);
  if (any(id.xy >= dims)) {
    return;
  }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  if (isSolidUv(uv) || u32(cfg.modeCfg.x + 0.5) != 0u) {
    textureStore(waveDst, id.xy, vec4f(0.0, 0.0, 0.0, 0.5));
    return;
  }
  let hasSolid = cfg.modeCfg.w > 0.5;
  let e1 = select(vec2f(0.34, 0.50), vec2f(0.16, 0.44), hasSolid);
  let e2 = select(vec2f(0.66, 0.50), vec2f(0.16, 0.56), hasSolid);
  let omega = clamp(cfg.simCfg.z, 1.0, 12.0) * TAU;
  let k = omega / (sqrt(WAVE_C2) * 120.0 / 200.0);
  let d1 = length((uv - e1) * ASPECT);
  let d2 = length((uv - e2) * ASPECT);
  let env1 = exp(-(d1 * d1) / 0.045) / sqrt(1.0 + d1 * 18.0);
  let env2 = exp(-(d2 * d2) / 0.045) / sqrt(1.0 + d2 * 18.0);
  let uCur = 0.85 * (env1 * sin(-k * d1) + env2 * sin(-k * d2));
  let uPrev = 0.85 * (env1 * sin(-k * d1 - omega / 120.0) + env2 * sin(-k * d2 - omega / 120.0));
  let envVal = min(0.55 * (env1 + env2), 2.2);
  textureStore(waveDst, id.xy, vec4f(uCur, uPrev, envVal, 0.5));
}

// ---------------------------------------------------------------------------
// Kernel 2: 2D Damped Acoustic Wave Equation (bindings: 0, 1, 2, 3, 4, 5, 6)
// ---------------------------------------------------------------------------
@compute @workgroup_size(8, 8)
fn stepWaves(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(waveDst);
  if (any(id.xy >= dims)) {
    return;
  }

  let ic = vec2i(id.xy);
  let iDims = vec2i(dims);
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);

  // Exact Dirichlet reflective wall condition on painted walls & SDF obstacles.
  if (isSolidUv(uv)) {
    textureStore(waveDst, id.xy, vec4f(0.0, 0.0, 0.0, 0.5));
    return;
  }

  let curState = textureLoad(waveSrc, ic, 0);
  let uCur = curState.x;
  let uPrev = curState.y;
  var envVal = curState.z;
  var tintVal = curState.w;

  // Isotropic 9-point Laplacian for circular wavefronts without grid anisotropy.
  let uL = loadWaveHeight(ic + vec2i(-1, 0), iDims);
  let uR = loadWaveHeight(ic + vec2i(1, 0), iDims);
  let uD = loadWaveHeight(ic + vec2i(0, -1), iDims);
  let uU = loadWaveHeight(ic + vec2i(0, 1), iDims);

  let uDL = loadWaveHeight(ic + vec2i(-1, -1), iDims);
  let uDR = loadWaveHeight(ic + vec2i(1, -1), iDims);
  let uUL = loadWaveHeight(ic + vec2i(-1, 1), iDims);
  let uUR = loadWaveHeight(ic + vec2i(1, 1), iDims);

  let laps = 0.8 * (uL + uR + uD + uU) + 0.2 * (uDL + uDR + uUL + uUR) - 4.0 * vec2f(uCur, uPrev);
  let lap = laps.x;

  // Soft absorbing sponge border to prevent muddy canvas-edge ringing.
  let edgeDist = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let sponge = (1.0 - smoothstep(0.0, 0.055, edgeDist)) * 0.16;
  let damp = clamp(cfg.simCfg.w + sponge, 0.002, 0.24);

  // Strong waves break: there the water is viscous, or ripples the size of a cell stay and look like scales.
  // The fine fringes of the quiet field are far weaker and keep their height.
  let breaking = 0.05 * smoothstep(0.12, 0.5, envVal);
  var uNext = (2.0 - damp) * uCur - (1.0 - damp) * uPrev + WAVE_C2 * lap + breaking * (laps.x - laps.y);

  let simTime = cfg.simCfg.y; // this step's own time, so the emitters stay in phase with the wave
  let omega = clamp(cfg.simCfg.z, 1.0, 12.0) * TAU;
  let modeId = u32(cfg.modeCfg.x + 0.5);

  // Subtle Navier-Stokes velocity disturbance coupling into wave medium.
  let vel = sampleVelocity(uv);
  let speed2 = dot(vel, vel);
  if (speed2 > 0.0004) {
    let ripple = sin(omega * simTime * 0.65 + dot(uv * ASPECT, vel) * 28.0);
    uNext += clamp((sqrt(speed2) - 0.02) * 0.02, 0.0, 0.006) * ripple;
  }

  // Interactive strokes & persistent elements inject crisp circular waves.
  let count = u32(cfg.optCfg.z + 0.5);
  var hasElementEmitter = false;

  for (var idx = 0u; idx < count; idx++) {
    let s = strokesBuf[idx];
    let kind = u32(s.style.x + 0.5);

    if (kind == 0u) {
      let path = (s.seg.zw - s.seg.xy) * ASPECT;
      let rel = (uv - s.seg.xy) * ASPECT;
      let segLen2 = dot(path, path);
      let proj = clamp(dot(rel, path) / max(segLen2, 1e-6), 0.0, 1.0);
      let d = length(rel - path * proj);
      let rad = max(0.014 * max(s.force.w, 0.45), 0.009);
      let g = exp(-(d * d) / (rad * rad));
      if (g > 0.002) {
        // The finger holds the water at a height instead of adding to it: piled up, it hit the limit below and broke.
        let drive = sin(omega * simTime + s.style.z * 1.7);
        let amp = clamp(0.45 + length(s.force.xy) * 0.015, 0.35, 1.25);
        uNext = mix(uNext, drive * amp, g * 0.6);
        tintVal = mix(tintVal, fract(s.style.z * 0.16), g * 0.35);
      }
    } else if (kind == 5u) {
      // Eraser silences/damps acoustic waves cleanly.
      let d = length((uv - s.seg.zw) * ASPECT);
      let rad = max(0.045 * max(s.force.w, 0.5), 0.02);
      let g = exp(-(d * d) / (rad * rad));
      uNext *= (1.0 - 0.82 * g);
      envVal *= (1.0 - 0.75 * g);
    } else if (kind >= 1u && kind <= 4u) {
      hasElementEmitter = true;
      let d = length((uv - s.seg.xy) * ASPECT);
      let rad = 0.016;
      let g = exp(-(d * d) / (rad * rad));
      if (g > 0.002) {
        let phaseOff = f32(idx) * 0.85 + s.style.z * 0.5;
        let osc = sin(omega * simTime + phaseOff);
        let str = clamp(s.style.w, 0.25, 2.5);
        uNext = mix(uNext, osc * 1.15 * str, g * 0.72);
        tintVal = mix(tintVal, fract(s.style.z * 0.16), g * 0.4);
      }
    }
  }

  // Built-in coherent harmonic oscillators in Mode 0 when no persistent elements exist.
  if (modeId == 0u && !hasElementEmitter) {
    let hasSolid = cfg.modeCfg.w > 0.5;
    // When obstacles (e.g. Young's double slits) are painted, drive from left-side emitters;
    // otherwise use a symmetric dual-source interferometer pair.
    let e1 = select(vec2f(0.34, 0.50), vec2f(0.16, 0.44), hasSolid);
    let e2 = select(vec2f(0.66, 0.50), vec2f(0.16, 0.56), hasSolid);
    let d1 = length((uv - e1) * ASPECT);
    let d2 = length((uv - e2) * ASPECT);
    let g1 = exp(-(d1 * d1) / (0.015 * 0.015));
    let g2 = exp(-(d2 * d2) / (0.015 * 0.015));
    let drive1 = sin(omega * simTime);
    let drive2 = sin(omega * simTime + select(0.0, 0.0, hasSolid));
    let mask = max(g1, g2);
    if (mask > 0.002) {
      uNext = mix(uNext, (g1 * drive1 + g2 * drive2) * 1.22, clamp(mask * 0.82, 0.0, 0.92));
    }
  }

  uNext = clamp(uNext, -2.5, 2.5);
  let instEnergy = abs(uNext) * 0.85 + uNext * uNext * 0.25;
  envVal = mix(envVal, min(instEnergy, 2.2), 0.075);

  textureStore(waveDst, id.xy, vec4f(uNext, uCur, envVal, tintVal));
}

// ---------------------------------------------------------------------------
// Kernel 3: 32,768 GPU Chladni Sand Grains (bindings: 0, 1, 2, 3, 4, 5, 7)
// ---------------------------------------------------------------------------
@compute @workgroup_size(128)
fn stepGrains(@builtin(global_invocation_id) id: vec3u) {
  let idx = id.x;
  let total = u32(cfg.gridCfg.z);
  if (idx >= total) {
    return;
  }

  var gr = grainsRW[idx];
  let dt = clamp(cfg.simCfg.x, 0.0, 0.04);
  let simTime = cfg.simCfg.y;
  let doReset = cfg.gridCfg.w > 0.5 || gr.size <= 0.0;

  if (doReset) {
    let s0 = idx * 747796405u + 2891336453u;
    let rx = hash1u(s0 + 11u);
    let ry = hash1u(s0 + 29u);
    let rj = hash1u(s0 + 47u);
    let rs = hash1u(s0 + 73u);
    let rh = hash1u(s0 + 97u);
    gr.pos = vec2f(0.03 + 0.94 * rx, 0.03 + 0.94 * ry);
    gr.vel = vec2f(0.0);
    gr.jitter = rj;
    gr.size = 0.65 + 0.85 * rs;
    gr.hue = rh;
    gr.settled = 0.0;
    grainsRW[idx] = gr;
    return;
  }

  if (dt <= 0.0) {
    return;
  }

  let uv = clamp(gr.pos, vec2f(0.006), vec2f(0.994));

  // Evaluate Chladni standing-wave potential + live 2D wave ripples.
  let fVal = chladniField(uv);
  let fGrad = chladniGrad(uv);
  let waveSample = textureSampleLevel(waveSrc, linSampler, uv, 0.0);
  let waveH = waveSample.x;
  let vibAmp = abs(fVal) + 0.42 * abs(waveH);

  // Acoustic gradient drift toward nodal lines (F(x, y) == 0).
  let signF = select(-1.0, 1.0, fVal >= 0.0);
  let gradLen = length(fGrad);
  let nodalPull = select(vec2f(0.0), -signF * (fGrad / max(gradLen, 0.15)), gradLen > 1e-4);

  // High-frequency stochastic plate vibration proportional to |F(x,y)|.
  let tick = u32(simTime * 120.0) * 1664525u + idx * 1013904223u;
  let ang = hash1u(tick + 13u) * TAU;
  let mag = hash1u(tick + 37u);
  let freqGain = 0.55 + 0.12 * clamp(cfg.simCfg.z, 1.0, 12.0);
  let shake = vec2f(cos(ang), sin(ang)) * (vibAmp * vibAmp * 1.15 + vibAmp * 0.48) * (0.4 + 0.8 * mag) * freqGain;

  // Fluid velocity coupling.
  let fluidVel = sampleVelocity(uv);

  var acc = nodalPull * (0.52 * clamp(abs(fVal) * 2.2, 0.0, 1.0) * freqGain) + shake + fluidVel * 1.85;

  // Interactive brush & element coupling on sand grains.
  let count = u32(cfg.optCfg.z + 0.5);
  for (var sIdx = 0u; sIdx < count; sIdx++) {
    let s = strokesBuf[sIdx];
    let kind = u32(s.style.x + 0.5);
    let rel = (uv - s.seg.zw) * ASPECT;
    let dist = length(rel);
    let rad = max(0.055 * max(s.force.w, 0.4), 0.022);
    if (dist < rad * 2.6) {
      let falloff = exp(-(dist * dist) / (rad * rad));
      let dir = select(vec2f(cos(ang), sin(ang)), rel / max(dist, 1e-4), dist > 1e-4);
      if (kind == 0u) {
        // Brush pushes and scatters sand grains.
        acc += (s.force.xy * 0.012 + dir * 0.95) * falloff;
      } else if (kind == 1u) {
        // Vortex swirls grains tangentially.
        let tang = vec2f(-dir.y, dir.x) * s.force.z;
        acc += tang * 1.4 * falloff * s.style.w;
      } else if (kind == 2u) {
        // Blackhole pulls grains inward.
        acc -= dir * 1.5 * falloff * s.style.w;
      } else if (kind == 3u || kind == 4u) {
        // Jet / source blows grains outward.
        acc += (dir * 1.2 + s.force.xy * 0.45) * falloff * s.style.w;
      } else if (kind == 5u) {
        // Eraser clears grains outward.
        acc += dir * 2.1 * falloff;
      }
    }
  }

  // Integrate with strong plate friction so grains settle crisply onto nodal lines.
  let drag = exp(-dt * mix(6.5, 14.0, 1.0 - clamp(vibAmp * 1.8, 0.0, 1.0)));
  gr.vel = gr.vel * drag + acc * dt;
  let maxSpd = 0.65;
  let spd = length(gr.vel);
  if (spd > maxSpd) {
    gr.vel = gr.vel * (maxSpd / spd);
  }

  var nextPos = uv + (gr.vel / ASPECT) * dt;

  // Bounce softly off plate borders.
  if (nextPos.x < 0.012 || nextPos.x > 0.988) {
    gr.vel.x = -gr.vel.x * 0.45;
    nextPos.x = clamp(nextPos.x, 0.012, 0.988);
  }
  if (nextPos.y < 0.012 || nextPos.y > 0.988) {
    gr.vel.y = -gr.vel.y * 0.45;
    nextPos.y = clamp(nextPos.y, 0.012, 0.988);
  }

  // Push out of solid obstacles when active.
  if (cfg.modeCfg.w > 0.5) {
    let sol = sampleSolid(nextPos);
    if (sol.g <= 0.004 || sol.x > 0.5) {
      let nRaw = sol.ba;
      let nLen = length(nRaw);
      if (nLen > 1e-4) {
        let nrm = nRaw / nLen;
        nextPos = clamp(nextPos + nrm * (0.007 - min(sol.g, 0.004)) / ASPECT, vec2f(0.012), vec2f(0.988));
        gr.vel = reflect(gr.vel, nrm) * 0.35;
      }
    }
  }

  gr.pos = nextPos;
  let calm = 1.0 - clamp(vibAmp * 2.4 + spd * 1.8, 0.0, 1.0);
  gr.settled = mix(gr.settled, calm, clamp(dt * 6.0, 0.0, 1.0));
  grainsRW[idx] = gr;
}

// ---------------------------------------------------------------------------
// Fullscreen Vertex Shader (shared by Mode 0 waves & Mode 1 plate)
// ---------------------------------------------------------------------------
struct FullscreenOut {
  @builtin(position) clipPos: vec4f,
  @location(0) screenUv: vec2f,
}

@vertex
fn vsFullscreen(@builtin(vertex_index) vid: u32) -> FullscreenOut {
  let pts = array<vec2f, 3>(
    vec2f(-1.0, -1.0),
    vec2f(3.0, -1.0),
    vec2f(-1.0, 3.0)
  );
  let p = pts[vid];
  var res: FullscreenOut;
  res.clipPos = vec4f(p, 0.0, 1.0);
  res.screenUv = vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return res;
}

// GGX microfacet specular term for crisp water/caustic sun glints.
fn ggxSpec(nrm: vec3f, viewDir: vec3f, lightDir: vec3f, rough: f32) -> f32 {
  let halfVec = normalize(viewDir + lightDir);
  let ndh = max(dot(nrm, halfVec), 0.0);
  let ndv = max(dot(nrm, viewDir), 0.001);
  let ndl = max(dot(nrm, lightDir), 0.001);
  let a = rough * rough;
  let a2 = a * a;
  let denom = ndh * ndh * (a2 - 1.0) + 1.0;
  let dTerm = a2 / max(PI * denom * denom, 1e-5);
  let k = (rough + 1.0) * (rough + 1.0) * 0.125;
  let gV = ndv / (ndv * (1.0 - k) + k);
  let gL = ndl / (ndl * (1.0 - k) + k);
  return dTerm * gV * gL / max(4.0 * ndv * ndl, 1e-4);
}

// ---------------------------------------------------------------------------
// A point source's wave is some twenty times weaker away from it: amplify the far field, soften the source.
// ---------------------------------------------------------------------------
// Cubic B-spline in four taps: the cells of the grid do not show on a large screen.
fn waveAt(uv: vec2f) -> vec4f {
  let dims = vec2f(cfg.gridCfg.x, cfg.gridCfg.y);
  let at = clamp(uv, vec2f(0.0), vec2f(1.0)) * dims - 0.5;
  let f = fract(at);
  let home = floor(at) + 0.5;
  let w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  let w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  let near = w0 + w1;
  let a = (home - 1.0 + w1 / near) / dims;
  let b = (home + 1.0 + f * f * f / 6.0 / (1.0 - near)) / dims;
  return mix(
    mix(textureSampleLevel(waveSrc, linSampler, b, 0.0), textureSampleLevel(waveSrc, linSampler, vec2f(a.x, b.y), 0.0), near.x),
    mix(textureSampleLevel(waveSrc, linSampler, vec2f(b.x, a.y), 0.0), textureSampleLevel(waveSrc, linSampler, a, 0.0), near.x),
    near.y);
}
fn seen(h: f32) -> f32 {
  let a = h * 8.0;
  return a / (1.0 + 0.4 * abs(a));
}

// ---------------------------------------------------------------------------
// Fragment Shader (Mode 0): 2.5D Caustic Crests, Interference Fringes & GGX Glints
// (bindings: 0, 2, 3, 4)
// ---------------------------------------------------------------------------
@fragment
fn fsWaves(v: FullscreenOut) -> @location(0) vec4f {
  let uv = mapViewUv(v.screenUv);
  let cells = fwidth(uv.y) * cfg.gridCfg.y; // cells of the grid in one pixel
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4f(0.0);
  }

  let sol = sampleSolid(uv);
  if (cfg.modeCfg.w > 0.5 && (sol.x > 0.5 || sol.g <= 0.0)) {
    return vec4f(0.0);
  }

  let texel = 1.0 / vec2f(cfg.gridCfg.x, cfg.gridCfg.y);
  let c = waveAt(uv);
  let hL = seen(waveAt(uv - vec2f(texel.x, 0.0)).x);
  let hR = seen(waveAt(uv + vec2f(texel.x, 0.0)).x);
  let hD = seen(waveAt(uv - vec2f(0.0, texel.y)).x);
  let hU = seen(waveAt(uv + vec2f(0.0, texel.y)).x);

  let h = seen(c.x);
  let envVal = seen(c.z);
  let gx = (hR - hL) * 4.8;
  let gy = (hU - hD) * 4.8;
  let slope2 = gx * gx + gy * gy;
  let nrm = normalize(vec3f(-gx, -gy, 1.0));

  // Second-derivative curvature highlights sharp caustic crests.
  let curv = max(0.0, 4.0 * h - (hL + hR + hD + hU));
  let caustic = pow(clamp(curv * 2.4 + max(h, 0.0) * 0.45, 0.0, 1.6), 1.7);

  // Interference fringe modulation from wave envelope and phase.
  let fringe = smoothstep(0.04, 0.72, envVal);
  let phaseIdx = fract(0.18 + h * 0.24 + envVal * 0.32 + cfg.lookCfg.z);
  let palCol = samplePalette(phaseIdx);
  let deepCol = samplePalette(fract(0.04 + cfg.lookCfg.z)) * 0.22;

  // Movable sun lighting with GGX specular glints.
  let sunPos = vec2f(cfg.optCfg.x, cfg.optCfg.y);
  let toSun = (sunPos - uv) * ASPECT;
  let lightDir = normalize(vec3f(toSun.x, -toSun.y, 0.58));
  let viewDir = vec3f(0.0, 0.0, 1.0);
  let ndl = max(dot(nrm, lightDir), 0.0);
  // Still water would mirror the sun as one flat grey disc: only strong waves glint, not the last ripples near the edges.
  // The glint is as wide as the turn of the surface across a pixel. Thinner, it was a dot that came and went.
  let turn = 9.6 * cells * vec2f(hL + hR - 2.0 * h, hU + hD - 2.0 * h);
  let spec = ggxSpec(nrm, viewDir, lightDir, pow(0.000384 + min(dot(turn, turn), 0.16), 0.25)) * smoothstep(0.15, 0.9, envVal);
  let fresnel = pow(1.0 - max(dot(nrm, viewDir), 0.0), 3.0);

  let crestTint = mix(palCol, vec3f(0.95, 0.99, 1.0), 0.55);
  var col = mix(deepCol, palCol * (0.48 + 0.75 * ndl), clamp(fringe * 0.85 + abs(h) * 0.45, 0.0, 1.0));
  col += crestTint * caustic * 0.72;
  col += vec3f(1.0, 0.96, 0.88) * min(spec * 0.42, 2.2);
  col += palCol * fresnel * 0.55;

  // Subtle diffractive highlight along obstacle edges.
  if (cfg.modeCfg.w > 0.5 && sol.g > 0.0 && sol.g < 0.018) {
    let rim = 1.0 - smoothstep(0.0, 0.018, sol.g);
    col += crestTint * rim * (0.22 + 0.45 * fringe);
  }

  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  col = mix(vec3f(luma), col, cfg.lookCfg.y) * cfg.lookCfg.x;

  let alpha = clamp((0.28 + 0.58 * fringe + 0.35 * min(slope2, 1.2) + 0.25 * caustic) * cfg.lookCfg.w, 0.0, 0.96);
  return vec4f(col, alpha);
}

// ---------------------------------------------------------------------------
// Fragment Shader (Mode 1 Background): Subtle Dark Resonant Chladni Plate
// (bindings: 0, 2, 3, 4)
// ---------------------------------------------------------------------------
@fragment
fn fsPlate(v: FullscreenOut) -> @location(0) vec4f {
  let uv = mapViewUv(v.screenUv);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4f(0.0);
  }

  let sol = sampleSolid(uv);
  if (cfg.modeCfg.w > 0.5 && (sol.x > 0.5 || sol.g <= 0.0)) {
    return vec4f(0.0);
  }

  let fVal = chladniField(uv);
  let waveH = textureSampleLevel(waveSrc, linSampler, uv, 0.0).x;
  let combined = fVal + 0.28 * waveH;

  // Faint metallic brushed plate with subtle harmonic nodal contour lines.
  let nodalGlow = exp(-abs(combined) * 14.0);
  let harmonicRing = pow(0.5 + 0.5 * cos(combined * 18.0), 4.0) * 0.14;

  let palCol = samplePalette(fract(0.58 + abs(fVal) * 0.22 + cfg.lookCfg.z));
  let baseDark = vec3f(0.028, 0.032, 0.048);
  let radialVig = 1.0 - 0.35 * dot((uv - 0.5) * ASPECT, (uv - 0.5) * ASPECT);

  var col = baseDark * radialVig;
  col += palCol * (nodalGlow * 0.22 + harmonicRing * 0.55);
  col += vec3f(0.92, 0.80, 0.48) * nodalGlow * 0.08;
  col *= cfg.lookCfg.x;

  return vec4f(col, 0.72 * cfg.lookCfg.w);
}

// ---------------------------------------------------------------------------
// Instanced 2.5D Sand Grain Shaders (Mode 1) (bindings: 0, 8)
// ---------------------------------------------------------------------------
struct GrainOut {
  @builtin(position) clipPos: vec4f,
  @location(0) localUv: vec2f,
  @location(1) tint: vec3f,
  @location(2) settled: f32,
}

@vertex
fn vsGrain(@builtin(vertex_index) vid: u32, @builtin(instance_index) inst: u32) -> GrainOut {
  let corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0),  vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  let corner = corners[vid];
  let gr = grainsRO[inst];

  let aspect = max(cfg.viewCfg.z, 0.1);
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
  let viewPx = max(cfg.viewCfg.xy, vec2f(1.0));

  // Subtle radius boost when grains settle onto crisp nodal ridges.
  let basePx = mix(1.35, 1.95, gr.settled) * gr.size;
  let radiusPx = basePx * clamp(viewPx.x / 1280.0, 0.75, 2.2);
  let posUv = gr.pos + (corner * radiusPx) * scale / viewPx;
  let shift = vec2f(0.0, cfg.viewCfg.w);
  let ndc = (posUv - 0.5 - shift) * vec2f(2.0, -2.0) / scale;

  // Warm golden sand blended with active palette accents.
  let gold = mix(vec3f(0.94, 0.78, 0.44), vec3f(1.0, 0.94, 0.72), gr.settled);
  let pal = samplePalette(fract(0.45 + gr.hue * 0.35 + cfg.lookCfg.z));
  let tint = mix(gold, pal, 0.28);

  var res: GrainOut;
  res.clipPos = vec4f(ndc, 0.0, 1.0);
  res.localUv = corner;
  res.tint = tint;
  res.settled = gr.settled;
  return res;
}

@fragment
fn fsGrain(v: GrainOut) -> @location(0) vec4f {
  let r2 = dot(v.localUv, v.localUv);
  if (r2 > 1.0) {
    discard;
  }

  // Spherical 2.5D sand grain shading with sun specular glint.
  let nz = sqrt(max(1.0 - r2, 0.0));
  let nrm = normalize(vec3f(v.localUv.x, -v.localUv.y, nz));
  let lightDir = normalize(vec3f((cfg.optCfg.x - 0.5) * 1.4, -(cfg.optCfg.y - 0.5) * 1.4, 0.85));
  let ndl = max(dot(nrm, lightDir), 0.0);
  let halfVec = normalize(lightDir + vec3f(0.0, 0.0, 1.0));
  let spec = pow(max(dot(nrm, halfVec), 0.0), 22.0) * (0.35 + 0.55 * v.settled);

  var col = v.tint * (0.32 + 0.88 * ndl) + vec3f(1.0, 0.97, 0.88) * spec;
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  col = mix(vec3f(luma), col, cfg.lookCfg.y) * cfg.lookCfg.x;

  let alpha = (1.0 - smoothstep(0.55, 1.0, sqrt(r2))) * mix(0.68, 0.96, v.settled) * cfg.lookCfg.w;
  return vec4f(col, alpha);
}
`;

export async function makeWaves(device, format = "rgba16float") {
  const shader = device.createShaderModule({
    label: "Waves & Chladni Cymatics",
    code: shaderCode
  });
  const diag = await shader.getCompilationInfo();
  const errs = diag.messages.filter(m => m.type === "error");
  if (errs.length) {
    throw new Error("waves.wgsl: " + errs.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  }

  const alphaBlend = {
    color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }
  };

  const [resetPipeline, stepWavesPipeline, stepGrainsPipeline, drawWavesPipeline, drawPlatePipeline, drawGrainsPipeline] =
    await Promise.all([
      device.createComputePipelineAsync({
        label: "wavesReset",
        layout: "auto",
        compute: { module: shader, entryPoint: "resetWaves" }
      }),
      device.createComputePipelineAsync({
        label: "wavesStep",
        layout: "auto",
        compute: { module: shader, entryPoint: "stepWaves" }
      }),
      device.createComputePipelineAsync({
        label: "chladniStepGrains",
        layout: "auto",
        compute: { module: shader, entryPoint: "stepGrains" }
      }),
      device.createRenderPipelineAsync({
        label: "wavesDraw",
        layout: "auto",
        vertex: { module: shader, entryPoint: "vsFullscreen" },
        fragment: { module: shader, entryPoint: "fsWaves", targets: [{ format, blend: alphaBlend }] }
      }),
      device.createRenderPipelineAsync({
        label: "chladniDrawPlate",
        layout: "auto",
        vertex: { module: shader, entryPoint: "vsFullscreen" },
        fragment: { module: shader, entryPoint: "fsPlate", targets: [{ format, blend: alphaBlend }] }
      }),
      device.createRenderPipelineAsync({
        label: "chladniDrawGrains",
        layout: "auto",
        vertex: { module: shader, entryPoint: "vsGrain" },
        fragment: { module: shader, entryPoint: "fsGrain", targets: [{ format, blend: alphaBlend }] }
      })
    ]);

  // Strictly lazy GPU resources (allocated only on first enabled update).
  let paramsBuffer = null;
  let stepBuffers = []; // one set of parameters per substep, each with its own time
  let sampler = null;
  let waveTex = [null, null];
  let waveViews = [null, null];
  let grainsBuffer = null;
  let fallbackTex = null;
  let fallbackView = null;
  let fallbackStrokeBuf = null;

  const uniformData = new Float32Array(56); // 224 bytes

  let enabled = false;
  let activeMode = 0;
  let ping = 0;
  let owedSteps = 0, doneSteps = 0;
  let needsWaveInit = true;
  let needsGrainInit = true;

  // Bind group caches.
  let lastSolid = null;
  let lastStrokesBuf = null;
  let resetGroups = [null, null];
  let stepWaveGroups = new WeakMap();
  let stepGrainGroups = new WeakMap();
  let drawWaveGroups = [null, null];
  let drawPlateGroups = [null, null];
  let drawGrainGroup = null;

  function clearBindGroups() {
    resetGroups = [null, null];
    stepWaveGroups = new WeakMap();
    stepGrainGroups = new WeakMap();
    drawWaveGroups = [null, null];
    drawPlateGroups = [null, null];
    drawGrainGroup = null;
  }

  function ensureResources() {
    if (paramsBuffer) return;

    paramsBuffer = device.createBuffer({
      label: "wavesParams",
      size: 224,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    stepBuffers = Array.from({ length: MAX_STEPS }, (_, i) => device.createBuffer({
      label: "wavesStepParams" + i,
      size: 224,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    }));
    sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });

    for (let i = 0; i < 2; i++) {
      waveTex[i] = device.createTexture({
        label: "waveField" + i,
        size: [WAVE_W, WAVE_H],
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST
      });
      waveViews[i] = waveTex[i].createView();
    }

    grainsBuffer = device.createBuffer({
      label: "chladniGrains",
      size: GRAIN_COUNT * 32,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    });

    ping = 0;
    needsWaveInit = true;
    needsGrainInit = true;
    clearBindGroups();
  }

  function ensureFallbackTex() {
    if (!fallbackTex) {
      fallbackTex = device.createTexture({
        label: "wavesFallbackTex",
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
        label: "wavesFallbackStrokes",
        size: 64,
        usage: GPUBufferUsage.STORAGE
      });
    }
    return fallbackStrokeBuf;
  }

  function getResetGroup(solidRes, dstIdx) {
    if (!resetGroups[dstIdx]) {
      resetGroups[dstIdx] = device.createBindGroup({
        layout: resetPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 3, resource: solidRes },
          { binding: 4, resource: sampler },
          { binding: 6, resource: waveViews[dstIdx] }
        ]
      });
    }
    return resetGroups[dstIdx];
  }

  function getStepWaveGroup(velRes, solidRes, strokeBuf, srcIdx, step) {
    const slot = srcIdx + 2 * step;
    let pair = stepWaveGroups.get(velRes);
    if (!pair) {
      pair = Array(2 * MAX_STEPS).fill(null);
      stepWaveGroups.set(velRes, pair);
    }
    if (!pair[slot]) {
      pair[slot] = device.createBindGroup({
        layout: stepWavesPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: stepBuffers[step] } },
          { binding: 1, resource: velRes },
          { binding: 2, resource: waveViews[srcIdx] },
          { binding: 3, resource: solidRes },
          { binding: 4, resource: sampler },
          { binding: 5, resource: { buffer: strokeBuf } },
          { binding: 6, resource: waveViews[1 - srcIdx] }
        ]
      });
    }
    return pair[slot];
  }

  function getStepGrainGroup(velRes, solidRes, strokeBuf, srcIdx) {
    let pair = stepGrainGroups.get(velRes);
    if (!pair) {
      pair = [null, null];
      stepGrainGroups.set(velRes, pair);
    }
    if (!pair[srcIdx]) {
      pair[srcIdx] = device.createBindGroup({
        layout: stepGrainsPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 1, resource: velRes },
          { binding: 2, resource: waveViews[srcIdx] },
          { binding: 3, resource: solidRes },
          { binding: 4, resource: sampler },
          { binding: 5, resource: { buffer: strokeBuf } },
          { binding: 7, resource: { buffer: grainsBuffer } }
        ]
      });
    }
    return pair[srcIdx];
  }

  function getDrawWaveGroup(solidRes, idx) {
    if (!drawWaveGroups[idx]) {
      drawWaveGroups[idx] = device.createBindGroup({
        layout: drawWavesPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: waveViews[idx] },
          { binding: 3, resource: solidRes },
          { binding: 4, resource: sampler }
        ]
      });
    }
    return drawWaveGroups[idx];
  }

  function getDrawPlateGroup(solidRes, idx) {
    if (!drawPlateGroups[idx]) {
      drawPlateGroups[idx] = device.createBindGroup({
        layout: drawPlatePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: waveViews[idx] },
          { binding: 3, resource: solidRes },
          { binding: 4, resource: sampler }
        ]
      });
    }
    return drawPlateGroups[idx];
  }

  function getDrawGrainGroup() {
    if (!drawGrainGroup) {
      drawGrainGroup = device.createBindGroup({
        layout: drawGrainsPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 8, resource: { buffer: grainsBuffer } }
        ]
      });
    }
    return drawGrainGroup;
  }

  function update(pass, velocityView, solidView, strokesBuffer, strokeCount, config, dt, time, reset, canvas, colors, solidActive) {
    if (!config || !config.wavesEnabled) {
      enabled = false;
      return;
    }

    enabled = true;
    ensureResources();

    const mode = Math.round(config.wavesMode ?? 0) === 1 ? 1 : 0;
    activeMode = mode;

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
      stepWaveGroups = new WeakMap();
      stepGrainGroups = new WeakMap();
    }

    const freq = Math.max(1, Math.min(12, config.wavesFreq ?? 4.5));
    const damping = Math.max(0.002, Math.min(0.06, config.wavesDamping ?? 0.012));
    const chladniM = Math.max(1, Math.min(9, Math.round(config.chladniM ?? 3)));
    const chladniN = Math.max(1, Math.min(9, Math.round(config.chladniN ?? 5)));

    const cw = Math.max(1, canvas?.width || 1280);
    const ch = Math.max(1, canvas?.height || 800);
    const canvasAspect = cw / ch;
    const scaleY = Math.min(1.0, 1.6 / Math.max(canvasAspect, 0.1));
    const tunnelShift = config.tunnel ? (1.0 - scaleY) * 0.5 : 0.0;

    const sunX = config.sunX ?? 0.50;
    const sunY = config.sunY ?? 0.27;
    const exposure = config.exposure ?? 1.05;
    const saturation = config.saturation ?? 1.05;
    const phaseShift = (config.phase ?? 0) / 360;
    const opacity = Math.max(0, Math.min(1, config.wavesOpacity ?? 0.92));

    const doGrainReset = !!(reset || needsGrainInit);

    uniformData.set([
      dt, time, freq, damping,
      mode, chladniM, chladniN, solidActive ? 1.0 : 0.0,
      WAVE_W, WAVE_H, GRAIN_COUNT, doGrainReset ? 1.0 : 0.0,
      cw, ch, canvasAspect, tunnelShift,
      sunX, sunY, activeStrokeCount, 0.5,
      exposure, saturation, phaseShift, opacity
    ], 0);

    if (colors && colors.length >= 32) {
      uniformData.set(colors.subarray ? colors.subarray(0, 32) : colors.slice(0, 32), 24);
    } else {
      uniformData.set(defaultColors, 24);
    }
    device.queue.writeBuffer(paramsBuffer, 0, uniformData);

    const wgX = Math.ceil(WAVE_W / 8);
    const wgY = Math.ceil(WAVE_H / 8);

    if (needsWaveInit || reset) {
      pass.setPipeline(resetPipeline);
      pass.setBindGroup(0, getResetGroup(solidRes, 0));
      pass.dispatchWorkgroups(wgX, wgY);
      pass.setBindGroup(0, getResetGroup(solidRes, 1));
      pass.dispatchWorkgroups(wgX, wgY);
      ping = 0;
      owedSteps = doneSteps = 0;
      needsWaveInit = false;
    }

    if (dt > 0) {
      // CFL-safe fixed steps (c2 = 0.22) ping-ponging wave0 <-> wave1.
      const due = fixedSteps(owedSteps, dt, STEP_RATE, MAX_STEPS);
      owedSteps = due.owed;
      pass.setPipeline(stepWavesPipeline);
      for (let i = 0; i < due.steps; i++) {
        uniformData[1] = ++doneSteps / STEP_RATE;
        device.queue.writeBuffer(stepBuffers[i], 0, uniformData);
        pass.setBindGroup(0, getStepWaveGroup(velRes, solidRes, strokeBuf, ping, i));
        pass.dispatchWorkgroups(wgX, wgY);
        ping = 1 - ping;
      }
    }

    if (mode === 1 && (dt > 0 || doGrainReset)) {
      pass.setPipeline(stepGrainsPipeline);
      pass.setBindGroup(0, getStepGrainGroup(velRes, solidRes, strokeBuf, ping));
      pass.dispatchWorkgroups(Math.ceil(GRAIN_COUNT / 128));
      needsGrainInit = false;
    }

    // Pre-build draw bind groups for active slice.
    getDrawWaveGroup(solidRes, ping);
    if (mode === 1) {
      getDrawPlateGroup(solidRes, ping);
      getDrawGrainGroup();
    }
  }

  function draw(pass) {
    if (!enabled || !waveTex[0]) {
      return;
    }
    if (activeMode === 1) {
      if (drawPlateGroups[ping]) {
        pass.setPipeline(drawPlatePipeline);
        pass.setBindGroup(0, drawPlateGroups[ping]);
        pass.draw(3);
      }
      if (drawGrainGroup) {
        pass.setPipeline(drawGrainsPipeline);
        pass.setBindGroup(0, drawGrainGroup);
        pass.draw(6, GRAIN_COUNT);
      }
    } else if (drawWaveGroups[ping]) {
      pass.setPipeline(drawWavesPipeline);
      pass.setBindGroup(0, drawWaveGroups[ping]);
      pass.draw(3);
    }
  }

  function isActive() {
    return enabled && !!waveTex[0];
  }

  // What a kept instant needs from this engine (see keepState in solver.js).
  const keep = () => isActive()
    ? { gpu: [waveTex[ping], ...(activeMode === 1 ? [grainsBuffer] : [])], memo: { owedSteps, doneSteps } } : null;
  function recall(memo) { ({ owedSteps, doneSteps } = memo); }

  return { update, draw, isActive, keep, recall };
}
