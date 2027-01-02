// Real-Time 2D Global Illumination via Radiance Sweeping (WebGPU / WGSL).
// Inspired by Holographic Radiance Cascades and Jason McGhee's Radiance Sweeping:
// scene-independent and frame-independent O(N^2 * K) multi-directional sweeps
// using O(N) workgroup shared-memory strips, exact step-length Beer-Lambert
// transmittance, optional 2nd diffuse bounce, and soft colored shadows.
// Strictly lazy-allocated: zero GPU buffers, textures, or pipelines when !config.giEnabled.

const GI_SIZES = {
  eco: [256, 160, 16],
  standard: [384, 240, 24],
  ultra: [512, 320, 32]
};

const FIXED_SCALE = 4096.0;

// The lamps of the studio: linear light in rgb, opacity in a. The picture of the workshop (watermill.js) draws them too.
export const studioLampWGSL = /* wgsl */ `
// Studio ceiling lamps & movable lamp emitter (returns linear HDR emission + opacity).
fn studioLamp(uv: vec2f, lamps: u32, movable: vec2f) -> vec4f {
  if (lamps == 0u) { return vec4f(0.0); }

  if (lamps == 1u) {
    // Warm-left + cool-right studio ceiling bars (cinematic two-tone GI, Video 1).
    var emit = vec3f(0.0);
    var occ = 0.0;
    if (uv.y < 0.032) {
      let leftBar = smoothstep(0.06, 0.095, uv.x) * (1.0 - smoothstep(0.28, 0.315, uv.x));
      let rightBar = smoothstep(0.685, 0.72, uv.x) * (1.0 - smoothstep(0.905, 0.94, uv.x));
      let yFall = 1.0 - smoothstep(0.012, 0.032, uv.y);
      emit += vec3f(6.2, 4.1, 2.15) * leftBar * yFall;
      emit += vec3f(1.65, 3.25, 6.4) * rightBar * yFall;
      occ = max(leftBar, rightBar) * yFall * 4.0;
    }
    return vec4f(emit, occ);
  }

  if (lamps == 2u) {
    // Soft architectural ceiling lighting (5 warm-cool studio spots + gentle diffuser bar, Videos 3 & 4).
    if (uv.y < 0.032) {
      let yFall = 1.0 - smoothstep(0.012, 0.032, uv.y);
      var m = 0.22;
      for (var i = 0u; i < 5u; i++) {
        let cx = 0.10 + f32(i) * 0.20;
        m = max(m, 1.0 - smoothstep(0.032, 0.055, abs(uv.x - cx)));
      }
      let tint = mix(vec3f(4.6, 4.35, 3.95), vec3f(3.85, 4.25, 4.65), uv.x);
      return vec4f(tint * m * yFall, m * yFall * 4.0);
    }
    return vec4f(0.0);
  }

  // lamps == 3u: movable round studio lamp at (sunX, sunY).
  let d = length((uv - movable) * vec2f(1.6, 1.0));
  let core = 1.0 - smoothstep(0.020, 0.042, d);
  return vec4f(vec3f(6.8, 5.2, 3.4) * core, core * 4.0);
}
`;

const radianceShader = /* wgsl */ `
struct GiParams {
  // w, h, K (slopes per quadrant), bouncePass (0 or 1)
  grid: vec4f,
  // giStrength, giBounce, giEmit, giDensity
  optics: vec4f,
  // giLamps (0..3), giBackdrop (0..1), solidActive (0/1), hasWatermill (0/1)
  scene: vec4f,
  // sunX, sunY, canvasW, canvasH
  view: vec4f,
  // mode, obstacleShader, time, smokeVol
  extra: vec4f,
  // softMatter (0/1), how much the lamps are turned down (the workshop is a dark room), unused
  soft: vec4f,
}

@group(0) @binding(0) var<uniform> cfg: GiParams;
@group(0) @binding(1) var sceneTex: texture_2d<f32>;
@group(0) @binding(2) var dyeTex: texture_2d<f32>;
@group(0) @binding(3) var solidTex: texture_2d<f32>;
@group(0) @binding(4) var wmMediumTex: texture_2d<f32>;
@group(0) @binding(5) var linSampler: sampler;
@group(0) @binding(6) var mediumDst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var albedoDst: texture_storage_2d<rgba16float, write>;

@group(0) @binding(8) var mediumSrc: texture_2d<f32>;
@group(0) @binding(9) var albedoSrc: texture_2d<f32>;
@group(0) @binding(10) var giSrc: texture_2d<f32>;
@group(0) @binding(11) var<storage, read_write> irrAtomic: array<atomic<u32>>;
@group(0) @binding(12) var giDst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(13) var compositeDst: texture_storage_2d<rgba16float, write>;

const PI: f32 = 3.14159265359;
const HALF_PI: f32 = 1.57079632679;
const FIXED_SCALE: f32 = ${FIXED_SCALE.toFixed(1)};

fn luma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

${studioLampWGSL}
// Pass 1: Build 2D optical medium (rgb = emission, a = extinction per GI texel)
// and surface diffuse albedo (rgb = bounce color, a = coverage/scatter mask).
// Uses exact integer-partition pixel reduction over sceneHDR so thousands of 1-px emissive
// particles (sparks, embers, tracers, plasma arcs) conserve flux with zero sub-texel dropout.
@compute @workgroup_size(8, 8)
fn buildMedium(@builtin(global_invocation_id) id: vec3u) {
  let w = u32(cfg.grid.x);
  let h = u32(cfg.grid.y);
  if (id.x >= w || id.y >= h) { return; }

  let cw = max(u32(cfg.view.z), 1u);
  let ch = max(u32(cfg.view.w), 1u);
  let uv = (vec2f(id.xy) + 0.5) / vec2f(f32(w), f32(h));

  let px0 = (id.x * cw) / w;
  let px1 = max(px0 + 1u, ((id.x + 1u) * cw) / w);
  let py0 = (id.y * ch) / h;
  let py1 = max(py0 + 1u, ((id.y + 1u) * ch) / h);
  let stepX = max(1u, (px1 - px0 + 5u) / 6u);
  let stepY = max(1u, (py1 - py0 + 5u) / 6u);

  var sumScene = vec3f(0.0);
  var sumEmit = vec3f(0.0);
  var peakEmit = vec3f(0.0);
  var sampCount = 0.0;

  for (var py = py0; py < py1; py += stepY) {
    let cy = min(py, ch - 1u);
    for (var px = px0; px < px1; px += stepX) {
      let cx = min(px, cw - 1u);
      let s = max(textureLoad(sceneTex, vec2u(cx, cy), 0).rgb, vec3f(0.0));
      sumScene += s;
      let pLum = luma(s);
      let pBright = smoothstep(0.22, 1.15, pLum);
      let pEmit = s * pBright;
      sumEmit += pEmit;
      peakEmit = max(peakEmit, pEmit);
      sampCount += 1.0;
    }
  }
  let invCount = 1.0 / max(sampCount, 1.0);
  let scene = vec4f(sumScene * invCount, 1.0);
  let avgEmit = sumEmit * invCount;
  // Energy-preserving average plus subtle isolated-spark assist, softly compressed so
  // both sparse sparks (2k) and dense particle clouds (65k-300k) illuminate without whiteout.
  let sparkAssist = max(peakEmit - avgEmit, vec3f(0.0)) * 0.028;
  let sceneEmit = (avgEmit + sparkAssist) / (vec3f(1.0) + (avgEmit + sparkAssist) * 1.6);

  let dye = textureSampleLevel(dyeTex, linSampler, uv, 0.0);
  let solid = textureSampleLevel(solidTex, linSampler, uv, 0.0);
  let isSolid = cfg.scene.z > 0.5 && solid.g <= 0.0;
  let wm = select(vec4f(0.0), textureSampleLevel(wmMediumTex, linSampler, uv, 0.0), cfg.scene.w > 0.5);

  let densityScale = cfg.optics.w;
  let emitGain = cfg.optics.z;
  let backdrop = cfg.scene.y;

  // Base atmospheric attenuation keeps distant light natural without clipping.
  var sigma = 0.0022;
  var emit = vec3f(0.0);
  var albedo = vec3f(0.42) * backdrop;
  var cover = 0.0;

  // Smoke & ink act as a participating volumetric medium.
  let dyeDens = clamp(dye.x, 0.0, 2.5);
  let sceneLum = luma(scene.rgb);
  let isSmoke = cfg.extra.x > 3.5 && cfg.extra.x < 4.5;
  let volDens = select(dyeDens * 0.028, dyeDens * 0.055, isSmoke);
  sigma += volDens * densityScale;
  if (dyeDens > 0.01) {
    let smokeTint = mix(vec3f(0.72, 0.71, 0.70), clamp(scene.rgb / max(sceneLum, 0.05), vec3f(0.2), vec3f(1.2)), 0.55);
    albedo = mix(albedo, smokeTint * 0.72, clamp(dyeDens * 0.85, 0.0, 0.92));
    cover = max(cover, clamp(dyeDens * 0.7, 0.0, 1.0));
  }

  // Watermill walls, rotating wheel, water, sand, and luminous floaters.
  if (cfg.scene.w > 0.5) {
    let wmSigma = max(wm.a, 0.0);
    // wmSigma >= 4.0 marks opaque walls/wheel/sand; 0.01..0.25 marks translucent water.
    sigma += wmSigma * select(densityScale, 1.0, wmSigma > 3.5);
    emit += max(wm.rgb, vec3f(0.0)) * (0.45 + 0.55 * emitGain);
    if (wmSigma > 0.004) {
      let matCol = clamp(scene.rgb, vec3f(0.08), vec3f(1.15));
      albedo = mix(albedo, matCol * select(0.78, 0.52, wmSigma > 3.5), clamp(wmSigma * 2.5, 0.0, 0.95));
      cover = max(cover, clamp(wmSigma * 2.0, 0.0, 1.0));
    }
  }

  // Painted walls & solid obstacles block light sharply.
  if (isSolid) {
    sigma = 9.0;
    let wallStyle = u32(cfg.extra.y + 0.5);
    if (wallStyle == 3u) {
      // Neon obstacle emits light into the GI field.
      emit += max(scene.rgb, vec3f(0.15, 0.75, 1.0)) * (1.2 * emitGain);
    }
    albedo = clamp(scene.rgb * 0.85 + vec3f(0.18), vec3f(0.12), vec3f(0.85));
    cover = 1.0;
  } else if (emitGain > 0.001) {
    if (cfg.scene.w < 0.5) {
      // Extract emissive energy from bright fluid, fire, plasma, fireworks, and thousands of sparks.
      emit += sceneEmit * emitGain * 0.24;
      if (sceneLum > 0.02) {
        albedo = mix(albedo, clamp(scene.rgb, vec3f(0.0), vec3f(1.0)) * 0.65, clamp(sceneLum * 0.7, 0.0, 0.85));
      }
    } else if (wm.a < 0.005) {
      // Allow extra tracers or painted sparks strictly in open air outside watermill water/sand/walls.
      let extraSpark = max(sceneEmit - vec3f(0.22), vec3f(0.0));
      emit += extraSpark * emitGain * 0.18;
    }
  }

  // Studio ceiling / movable lamps.
  let lamp = studioLamp(uv, u32(cfg.scene.x + 0.5), cfg.view.xy);
  if (lamp.a > 0.001) {
    emit += lamp.rgb * (1.0 - cfg.soft.y);
    sigma = max(sigma, lamp.a);
    cover = 1.0;
  }

  // Keep per-texel emission bounded for atomic fixed-point headroom.
  emit = min(emit, vec3f(12.0));
  textureStore(mediumDst, id.xy, vec4f(emit, sigma));
  textureStore(albedoDst, id.xy, vec4f(albedo, cover));
}

// Pass 2: Inject diffuse 2nd-bounce emission from first-pass irradiance.
@compute @workgroup_size(8, 8)
fn buildBounce(@builtin(global_invocation_id) id: vec3u) {
  let w = u32(cfg.grid.x);
  let h = u32(cfg.grid.y);
  if (id.x >= w || id.y >= h) { return; }
  let med = textureLoad(mediumSrc, id.xy, 0);
  let alb = textureLoad(albedoSrc, id.xy, 0);
  let gi1 = textureLoad(giSrc, id.xy, 0).rgb;
  // Diffuse surfaces re-radiate part of the incoming light (clamped for energy stability).
  let bounce = min(alb.rgb * gi1 * cfg.optics.y * select(0.16, 0.65, med.a > 1.5), vec3f(3.0));
  textureStore(mediumDst, id.xy, vec4f(min(med.rgb + bounce, vec3f(12.0)), med.a));
}

// Clear atomic irradiance accumulator.
@compute @workgroup_size(256)
fn clearIrr(@builtin(global_invocation_id) id: vec3u) {
  let total = u32(cfg.grid.x) * u32(cfg.grid.y) * 3u;
  if (id.x >= total) { return; }
  atomicStore(&irrAtomic[id.x], 0u);
}

var<workgroup> strip: array<vec4f, 512>;

fn addIrr(idxBase: u32, rad: vec3f) {
  let r = u32(clamp(rad.r * FIXED_SCALE, 0.0, 262143.0));
  let g = u32(clamp(rad.g * FIXED_SCALE, 0.0, 262143.0));
  let b = u32(clamp(rad.b * FIXED_SCALE, 0.0, 262143.0));
  if (r > 0u) { atomicAdd(&irrAtomic[idxBase], r); }
  if (g > 0u) { atomicAdd(&irrAtomic[idxBase + 1u], g); }
  if (b > 0u) { atomicAdd(&irrAtomic[idxBase + 2u], b); }
}

// Horizontal Radiance Sweeping (+X and -X quadrants, 2*K workgroups).
@compute @workgroup_size(256)
fn sweepH(
  @builtin(local_invocation_id) lid: vec3u,
  @builtin(workgroup_id) wid: vec3u
) {
  let w = u32(cfg.grid.x);
  let h = u32(cfg.grid.y);
  let K = u32(cfg.grid.z);
  let tid = lid.x;

  let gid = wid.x;
  let dirRight = gid < K;
  let k = gid % K;
  // Uniform angular spacing across [-pi/4, +pi/4] avoids zero-slope anisotropy & Jacobian bias.
  let theta = ((f32(k) + 0.5) / f32(K) - 0.5) * HALF_PI;
  let slope = tan(theta);
  let ds = sqrt(1.0 + slope * slope);

  // Initialize shared 1D frontier strip to zero (open dark borders).
  for (var y = tid; y < h; y += 256u) {
    strip[y] = vec4f(0.0);
  }
  workgroupBarrier();

  for (var step = 0u; step < w; step++) {
    let col = select(w - 1u - step, step, dirRight);
    var out0 = vec3f(0.0);
    var out1 = vec3f(0.0);
    let y0 = tid;
    let y1 = tid + 256u;

    if (y0 < h) {
      let fy = f32(y0) - slope;
      var inRad = vec3f(0.0);
      if (fy >= 0.0 && fy <= f32(h - 1u)) {
        let ia = u32(floor(fy));
        let ib = min(ia + 1u, h - 1u);
        inRad = mix(strip[ia].rgb, strip[ib].rgb, fract(fy));
      } else if (fy > -1.0 && fy < 0.0) {
        inRad = strip[0].rgb * (1.0 + fy);
      } else if (fy > f32(h - 1u) && fy < f32(h)) {
        inRad = strip[h - 1u].rgb * (f32(h) - fy);
      }
      addIrr((y0 * w + col) * 3u, inRad);
      let med = textureLoad(mediumSrc, vec2u(col, y0), 0);
      let trans = exp(-med.a * ds);
      let emitScale = mix(ds, 1.0, smoothstep(0.5, 2.0, med.a));
      out0 = inRad * trans + med.rgb * emitScale;
    }

    if (y1 < h) {
      let fy = f32(y1) - slope;
      var inRad = vec3f(0.0);
      if (fy >= 0.0 && fy <= f32(h - 1u)) {
        let ia = u32(floor(fy));
        let ib = min(ia + 1u, h - 1u);
        inRad = mix(strip[ia].rgb, strip[ib].rgb, fract(fy));
      } else if (fy > -1.0 && fy < 0.0) {
        inRad = strip[0].rgb * (1.0 + fy);
      } else if (fy > f32(h - 1u) && fy < f32(h)) {
        inRad = strip[h - 1u].rgb * (f32(h) - fy);
      }
      addIrr((y1 * w + col) * 3u, inRad);
      let med = textureLoad(mediumSrc, vec2u(col, y1), 0);
      let trans = exp(-med.a * ds);
      let emitScale = mix(ds, 1.0, smoothstep(0.5, 2.0, med.a));
      out1 = inRad * trans + med.rgb * emitScale;
    }

    workgroupBarrier();
    if (y0 < h) { strip[y0] = vec4f(out0, 0.0); }
    if (y1 < h) { strip[y1] = vec4f(out1, 0.0); }
    workgroupBarrier();
  }
}

// Vertical Radiance Sweeping (+Y and -Y quadrants, 2*K workgroups).
@compute @workgroup_size(256)
fn sweepV(
  @builtin(local_invocation_id) lid: vec3u,
  @builtin(workgroup_id) wid: vec3u
) {
  let w = u32(cfg.grid.x);
  let h = u32(cfg.grid.y);
  let K = u32(cfg.grid.z);
  let tid = lid.x;

  let gid = wid.x;
  let dirDown = gid < K;
  let k = gid % K;
  let theta = ((f32(k) + 0.5) / f32(K) - 0.5) * HALF_PI;
  let slope = tan(theta);
  let ds = sqrt(1.0 + slope * slope);

  for (var x = tid; x < w; x += 256u) {
    strip[x] = vec4f(0.0);
  }
  workgroupBarrier();

  for (var step = 0u; step < h; step++) {
    let row = select(h - 1u - step, step, dirDown);
    var out0 = vec3f(0.0);
    var out1 = vec3f(0.0);
    let x0 = tid;
    let x1 = tid + 256u;

    if (x0 < w) {
      let fx = f32(x0) - slope;
      var inRad = vec3f(0.0);
      if (fx >= 0.0 && fx <= f32(w - 1u)) {
        let ia = u32(floor(fx));
        let ib = min(ia + 1u, w - 1u);
        inRad = mix(strip[ia].rgb, strip[ib].rgb, fract(fx));
      } else if (fx > -1.0 && fx < 0.0) {
        inRad = strip[0].rgb * (1.0 + fx);
      } else if (fx > f32(w - 1u) && fx < f32(w)) {
        inRad = strip[w - 1u].rgb * (f32(w) - fx);
      }
      addIrr((row * w + x0) * 3u, inRad);
      let med = textureLoad(mediumSrc, vec2u(x0, row), 0);
      let trans = exp(-med.a * ds);
      let emitScale = mix(ds, 1.0, smoothstep(0.5, 2.0, med.a));
      out0 = inRad * trans + med.rgb * emitScale;
    }

    if (x1 < w) {
      let fx = f32(x1) - slope;
      var inRad = vec3f(0.0);
      if (fx >= 0.0 && fx <= f32(w - 1u)) {
        let ia = u32(floor(fx));
        let ib = min(ia + 1u, w - 1u);
        inRad = mix(strip[ia].rgb, strip[ib].rgb, fract(fx));
      } else if (fx > -1.0 && fx < 0.0) {
        inRad = strip[0].rgb * (1.0 + fx);
      } else if (fx > f32(w - 1u) && fx < f32(w)) {
        inRad = strip[w - 1u].rgb * (f32(w) - fx);
      }
      addIrr((row * w + x1) * 3u, inRad);
      let med = textureLoad(mediumSrc, vec2u(x1, row), 0);
      let trans = exp(-med.a * ds);
      let emitScale = mix(ds, 1.0, smoothstep(0.5, 2.0, med.a));
      out1 = inRad * trans + med.rgb * emitScale;
    }

    workgroupBarrier();
    if (x0 < w) { strip[x0] = vec4f(out0, 0.0); }
    if (x1 < w) { strip[x1] = vec4f(out1, 0.0); }
    workgroupBarrier();
  }
}

// Resolve atomic accumulator into normalized rgba16float irradiance texture.
@compute @workgroup_size(8, 8)
fn resolveIrr(@builtin(global_invocation_id) id: vec3u) {
  let w = u32(cfg.grid.x);
  let h = u32(cfg.grid.y);
  if (id.x >= w || id.y >= h) { return; }
  let base = (id.y * w + id.x) * 3u;
  let inv = 1.0 / (FIXED_SCALE * max(4.0 * cfg.grid.z, 1.0));
  let rad = vec3f(
    f32(atomicLoad(&irrAtomic[base])),
    f32(atomicLoad(&irrAtomic[base + 1u])),
    f32(atomicLoad(&irrAtomic[base + 2u]))
  ) * inv;
  textureStore(giDst, id.xy, vec4f(rad, 1.0));
}

// High-resolution opaque occluder mask at UV (0 = open air/water, 1 = opaque wall/obstacle/blade/sand).
fn occluderAt(pUv: vec2f) -> f32 {
  var occ = 0.0;
  if (cfg.scene.z > 0.5) {
    let sd = textureSampleLevel(solidTex, linSampler, pUv, 0.0).g;
    occ = max(occ, 1.0 - smoothstep(-0.002, 0.0025, sd));
  }
  if (cfg.scene.w > 0.5) {
    let wma = textureSampleLevel(wmMediumTex, linSampler, pUv, 0.0).a;
    occ = max(occ, smoothstep(1.6, 3.8, wma));
  }
  return occ;
}

// High-resolution shadow-casting mask (excludes self-luminous floaters, glowing wheel, and neon obstacles).
fn darkOccluderAt(pUv: vec2f, solidShadowMask: f32) -> f32 {
  var occ = 0.0;
  if (cfg.scene.z > 0.5 && solidShadowMask > 0.5) {
    let sd = textureSampleLevel(solidTex, linSampler, pUv, 0.0).g;
    occ = max(occ, 1.0 - smoothstep(-0.002, 0.0025, sd));
  }
  if (cfg.scene.w > 0.5) {
    let wmSample = textureSampleLevel(wmMediumTex, linSampler, pUv, 0.0);
    let hit = smoothstep(1.6, 3.8, wmSample.a);
    let hitEmit = luma(max(wmSample.rgb, vec3f(0.0)));
    occ = max(occ, hit * (1.0 - smoothstep(0.15, 0.85, hitEmit)));
  }
  return occ;
}

struct GiSample {
  irr: vec3f,
  grad: vec2f,
  avgLum: f32,
}

// Occlusion-aware bilateral 9-tap upsampling of irradiance:
// prevents light stored on wall faces from leaking across thin walls, obstacles, or wheel blades,
// and computes the unbiased local irradiance gradient from the same 9 taps for contact shadows.
fn sampleGiBilateral(uv: vec2f, pixOpaque: bool, hasOcc: bool) -> GiSample {
  let w = i32(cfg.grid.x);
  let h = i32(cfg.grid.y);
  let gPos = uv * cfg.grid.xy;
  let gCenter = vec2i(floor(gPos));

  var sumGi = vec3f(0.0);
  var sumW = 0.0;
  var sumPos = vec2f(0.0);
  var sumPosL = vec2f(0.0);
  var sumL = 0.0;

  // Soft matter: weights that fall to zero at the edge of the window, so that no texel shows as a square,
  // and a wider window inside opaque bodies, where the light fades over a few texels.
  let soft = cfg.soft.x > 0.5;
  let span = select(1, 3, soft && pixOpaque);
  let wide = f32(span) + 0.5;
  for (var dy = -span; dy <= span; dy++) {
    let ty = clamp(gCenter.y + dy, 0, h - 1);
    for (var dx = -span; dx <= span; dx++) {
      let tx = clamp(gCenter.x + dx, 0, w - 1);
      let tapCoord = vec2u(u32(tx), u32(ty));
      let tapCenter = vec2f(f32(tx) + 0.5, f32(ty) + 0.5);
      let delta = tapCenter - gPos;
      let fall = max(vec2f(1.0) - delta * delta / (wide * wide), vec2f(0.0));
      let wSpatial = select(exp(-0.72 * dot(delta, delta)), fall.x * fall.x * fall.y * fall.y, soft);

      let tapGi = textureLoad(giSrc, tapCoord, 0).rgb;
      var wOcc = 1.0;
      if (hasOcc) {
        let tapMed = textureLoad(mediumSrc, tapCoord, 0);
        let tapOpaque = tapMed.a > 2.5;
        if (!pixOpaque) {
          if (tapOpaque) {
            wOcc = 0.015;
          } else if (dx != 0 || dy != 0) {
            let tapUv = tapCenter / cfg.grid.xy;
            let wallBetween = occluderAt(0.5 * (uv + tapUv));
            wOcc = mix(1.0, 0.015, wallBetween);
          }
        } else {
          wOcc = select(0.45, 1.0, tapOpaque);
        }
      }

      let wt = wSpatial * wOcc;
      let lum = luma(tapGi);
      sumGi += tapGi * wt;
      sumW += wt;
      sumPos += delta * wt;
      sumPosL += delta * (lum * wt);
      sumL += lum * wt;
    }
  }

  let invW = 1.0 / max(sumW, 1e-5);
  let avgLum = sumL * invW;
  let grad = (sumPosL - avgLum * sumPos) * invW;
  return GiSample(sumGi * invW, grad, avgLum);
}

// Final full-resolution composite of Radiance Sweeping GI onto sceneHDR.
// Note: Sillage's finishFrame applies pow(c, 2.2) before AgX, so studio linear light
// is mapped cleanly back to display-referred sRGB-like space (pow(lin, 1/2.2)) here.
@compute @workgroup_size(8, 8)
fn compositeGI(@builtin(global_invocation_id) id: vec3u) {
  let cw = u32(cfg.view.z);
  let ch = u32(cfg.view.w);
  if (id.x >= cw || id.y >= ch) { return; }

  let uv = (vec2f(id.xy) + 0.5) / vec2f(f32(cw), f32(ch));
  let scene = textureLoad(sceneTex, id.xy, 0);
  let dye = textureSampleLevel(dyeTex, linSampler, uv, 0.0);
  let solid = textureSampleLevel(solidTex, linSampler, uv, 0.0);
  let isSolid = cfg.scene.z > 0.5 && solid.g <= 0.0;
  let wm = select(vec4f(0.0), textureSampleLevel(wmMediumTex, linSampler, uv, 0.0), cfg.scene.w > 0.5);
  let hasOcc = cfg.scene.z > 0.5 || cfg.scene.w > 0.5;
  let pixOpaque = isSolid || (cfg.scene.w > 0.5 && wm.a > 2.5);

  let giSample = sampleGiBilateral(uv, pixOpaque, hasOcc);
  var gi = giSample.irr * cfg.optics.x;

  // High-resolution short-range contact shadow micro-ray along local irradiance gradient.
  if (hasOcc && !pixOpaque && giSample.avgLum > 0.004) {
    let gradPix = giSample.grad * vec2f(f32(cw) / cfg.grid.x, f32(ch) / cfg.grid.y);
    let gradLen = length(gradPix);
    if (gradLen > 1e-4) {
      let stepUvPerPix = (gradPix / gradLen) / vec2f(f32(cw), f32(ch));
      let solidShadowMask = select(1.0, 0.0, u32(cfg.extra.y + 0.5) == 3u);
      var dists = array<f32, 4>(1.5, 3.5, 6.0, 9.0);
      var shadowHit = 0.0;
      for (var s = 0u; s < 4u; s++) {
        let sampleUv = uv + stepUvPerPix * dists[s];
        if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) { break; }
        let hit = darkOccluderAt(sampleUv, solidShadowMask);
        shadowHit = max(shadowHit, hit * (1.0 - f32(s) * 0.16));
      }
      let dirConf = smoothstep(0.02, 0.22, length(giSample.grad) / max(giSample.avgLum, 0.05));
      gi *= 1.0 - shadowHit * 0.56 * dirConf;
    }
  }

  let lamp = studioLamp(uv, u32(cfg.scene.x + 0.5), cfg.view.xy);

  let backdrop = cfg.scene.y;
  let strength = cfg.optics.x;
  var outCol = scene.rgb;

  if (backdrop > 0.001) {
    // Convert incoming scene color into linear light for physically consistent shading.
    // Soft matter: the scene comes multiplied by its coverage. Without this division, half covered pixels are darkened twice.
    let softMatter = cfg.soft.x > 0.5;
    let sceneLin = pow(max(select(scene.rgb, scene.rgb / max(scene.a, 0.004), softMatter), vec3f(0.0)), vec3f(2.2));
    let giLin = gi * 2.1;

    // Matte studio architectural backdrop (Videos 1-4): deep rich shadows, smooth lit wall.
    let wallAlbedo = vec3f(0.24, 0.255, 0.275);
    let wallLitLin = wallAlbedo * (0.14 + giLin * 1.15);

    // Separate self-emissive glow (floaters, glowing wheel, embers) from diffuse matter.
    let wmEmit = max(wm.rgb, vec3f(0.0));
    let selfEmitLin = wmEmit * 0.42;

    // Volumetric smoke cloud lit directly by the 2D GI field (Video 1).
    let isSmoke = cfg.extra.x > 3.5 && cfg.extra.x < 4.5;
    let smokeDens = select(0.0, clamp(dye.x * 1.15, 0.0, 0.92), isSmoke);
    let smokeLin = vec3f(0.46, 0.45, 0.44) * (0.09 + giLin * 1.35);

    // Watermill walls, wheel, water, and sand shaded cleanly by GI + soft self-emission.
    let wmCover = clamp(select(max(scene.a, wm.a * 4.5), scene.a, softMatter), 0.0, 1.0);
    let matterAlbedo = select(sceneLin, clamp(sceneLin * 0.85, vec3f(0.0), vec3f(0.95)), cfg.scene.w > 0.5);
    let litMatterLin = matterAlbedo * (0.28 + giLin * 1.25) + selfEmitLin;

    // Layer: matte studio wall -> volumetric smoke -> watermill/solid matter.
    var studioLin = mix(wallLitLin, smokeLin, smokeDens);
    let solidCover = select(wmCover, 1.0, isSolid);
    studioLin = mix(studioLin, litMatterLin, solidCover);
    // Soft air scattering from intense emitters (underwater caustics & halos).
    studioLin += giLin * (0.05 + 0.09 * smokeDens) * select(1.0, 0.2, isSolid);

    // Softly shoulder extreme linear values before converting back to Sillage's display-encoded sceneHDR.
    let compressed = studioLin / (vec3f(1.0) + studioLin * 0.22);
    let studioDisp = pow(max(compressed, vec3f(0.0)), vec3f(1.0 / 2.2));
    outCol = mix(scene.rgb, studioDisp, backdrop);
  } else {
    // Overlay GI on any standard dark Sillage scene without washing out blacks.
    let occ = select(0.0, 1.0, isSolid);
    let ambient = mix(1.0, 0.36, clamp(strength * 0.52, 0.0, 0.72));
    let giSoft = gi / (vec3f(1.0) + gi * 0.45);
    let lit = scene.rgb * (ambient + giSoft * 1.25);
    let airGlow = pow(max(giSoft * (0.14 + 0.24 * clamp(dye.x, 0.0, 1.0)) * (1.0 - 0.78 * occ), vec3f(0.0)), vec3f(1.0 / 2.0));
    outCol = lit + airGlow * 0.42;
  }

  // Crisp studio ceiling / movable lamp fixture.
  if (lamp.a > 0.05) {
    let fixture = pow(clamp(lamp.rgb * 0.16, vec3f(0.0), vec3f(1.35)), vec3f(1.0 / 2.2));
    outCol = max(outCol, fixture);
  }

  textureStore(compositeDst, id.xy, vec4f(max(outCol, vec3f(0.0)), max(scene.a, select(0.0, 1.0, backdrop > 0.001))));
}
`;

export async function makeRadiance(device) {
  const module = device.createShaderModule({ label: "radiance-sweeping", code: radianceShader });
  const entryPoints = ["buildMedium", "buildBounce", "clearIrr", "sweepH", "sweepV", "resolveIrr", "compositeGI"];
  const [buildMediumPipe, buildBouncePipe, clearIrrPipe, sweepHPipe, sweepVPipe, resolveIrrPipe, compositePipe] = await Promise.all(
    entryPoints.map(entryPoint => device.createComputePipelineAsync({
      label: "gi:" + entryPoint,
      layout: "auto",
      compute: { module, entryPoint }
    }))
  );

  const linSampler = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  const paramBuf = device.createBuffer({ label: "giParams", size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const paramBounceBuf = device.createBuffer({ label: "giParamsBounce", size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const paramData = new Float32Array(24);
  const paramBounceData = new Float32Array(24);

  // 1x1 zero fallback texture when watermill is inactive.
  const emptyTex = device.createTexture({
    label: "giEmpty", size: [1, 1], format: "rgba16float",
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
  });
  device.queue.writeTexture({ texture: emptyTex }, new Uint16Array(4), { bytesPerRow: 8 }, [1, 1]);
  const emptyView = emptyTex.createView();

  let giW = 0, giH = 0, outW = 0, outH = 0;
  let mediumTex = null, mediumView = null;
  let mediumBounceTex = null, mediumBounceView = null;
  let albedoTex = null, albedoView = null;
  let giTex = null, giView = null;
  let irrBuf = null;
  let outTex = null, outView = null;

  let active = false;
  const groups = new Map();
  let lastInputsKey = null;

  function ensureGiGrid(w, h) {
    if (giW === w && giH === h && mediumTex && irrBuf) return;
    mediumTex?.destroy();
    mediumBounceTex?.destroy();
    albedoTex?.destroy();
    giTex?.destroy();
    irrBuf?.destroy();

    giW = w; giH = h;
    const texUsage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
    mediumTex = device.createTexture({ label: "giMedium", size: [w, h], format: "rgba16float", usage: texUsage });
    mediumBounceTex = device.createTexture({ label: "giMediumBounce", size: [w, h], format: "rgba16float", usage: texUsage });
    albedoTex = device.createTexture({ label: "giAlbedo", size: [w, h], format: "rgba16float", usage: texUsage });
    giTex = device.createTexture({ label: "giIrradiance", size: [w, h], format: "rgba16float", usage: texUsage });
    mediumView = mediumTex.createView();
    mediumBounceView = mediumBounceTex.createView();
    albedoView = albedoTex.createView();
    giView = giTex.createView();

    irrBuf = device.createBuffer({ label: "giIrrAtomic", size: w * h * 12, usage: GPUBufferUsage.STORAGE });
    groups.clear();
  }

  function ensureOutput(w, h) {
    if (outW === w && outH === h && outTex) return;
    outTex?.destroy();
    outW = w; outH = h;
    outTex = device.createTexture({
      label: "giCompositeOut",
      size: [w, h],
      format: "rgba16float",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
    });
    outView = outTex.createView();
    groups.clear();
  }

  function makeGroup(pipe, entries) {
    return device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: Object.entries(entries).map(([binding, resource]) => ({
        binding: Number(binding),
        resource: resource instanceof GPUBuffer ? { buffer: resource } : resource
      }))
    });
  }

  function apply(encoder, { sceneView, dyeView, solidView, wmMediumView, canvasW, canvasH, config, solidActive, time, quality, compose, timestampWrites }) {
    active = !!config.giEnabled;
    if (!active || !sceneView || canvasW < 1 || canvasH < 1) return null;

    const [w, h, baseK] = GI_SIZES[compose && quality === "ultra" ? "standard" : quality] ?? GI_SIZES.standard; // the picture of the mill reads the light softly: the middle grid is enough
    ensureGiGrid(w, h);
    ensureOutput(canvasW, canvasH);

    const effWm = wmMediumView ?? emptyView;
    const key = [sceneView, dyeView, solidView, effWm];
    if (!lastInputsKey || key.some((v, i) => v !== lastInputsKey[i])) {
      groups.clear();
      lastInputsKey = key;
    }

    if (!groups.size) {
      groups.set("buildMedium", makeGroup(buildMediumPipe, {
        0: paramBuf, 1: sceneView, 2: dyeView, 3: solidView, 4: effWm, 5: linSampler, 6: mediumView, 7: albedoView
      }));
      groups.set("buildBounce", makeGroup(buildBouncePipe, {
        0: paramBuf, 6: mediumBounceView, 8: mediumView, 9: albedoView, 10: giView
      }));
      groups.set("clearIrr", makeGroup(clearIrrPipe, { 0: paramBuf, 11: irrBuf }));
      groups.set("sweepH1", makeGroup(sweepHPipe, { 0: paramBuf, 8: mediumView, 11: irrBuf }));
      groups.set("sweepV1", makeGroup(sweepVPipe, { 0: paramBuf, 8: mediumView, 11: irrBuf }));
      groups.set("resolveIrr1", makeGroup(resolveIrrPipe, { 0: paramBuf, 11: irrBuf, 12: giView }));

      groups.set("clearIrr2", makeGroup(clearIrrPipe, { 0: paramBounceBuf, 11: irrBuf }));
      groups.set("sweepH2", makeGroup(sweepHPipe, { 0: paramBounceBuf, 8: mediumBounceView, 11: irrBuf }));
      groups.set("sweepV2", makeGroup(sweepVPipe, { 0: paramBounceBuf, 8: mediumBounceView, 11: irrBuf }));
      groups.set("resolveIrr2", makeGroup(resolveIrrPipe, { 0: paramBounceBuf, 11: irrBuf, 12: giView }));

      groups.set("composite", makeGroup(compositePipe, {
        0: paramBuf, 1: sceneView, 2: dyeView, 3: solidView, 4: effWm, 5: linSampler, 8: mediumView, 10: giView, 13: outView
      }));
    }

    const strength = Math.max(0, Math.min(2.5, config.giStrength ?? 1.0));
    const bounce = Math.max(0, Math.min(1.5, config.giBounce ?? 0.55));
    const emit = Math.max(0, Math.min(2.5, config.giEmit ?? 0.9));
    const density = Math.max(0.2, Math.min(3.0, config.giDensity ?? 1.2));
    const lamps = Math.max(0, Math.min(3, Number(config.giLamps ?? 1)));
    const backdrop = Math.max(0, Math.min(1.0, config.giBackdrop ?? 0.0));

    paramData.set([
      w, h, baseK, 0,
      strength, bounce, emit, density,
      lamps, backdrop, solidActive ? 1 : 0, wmMediumView ? 1 : 0,
      config.sunX ?? 0.5, config.sunY ?? 0.27, canvasW, canvasH,
      config.mode ?? 0, config.obstacleShader ?? 0, time ?? 0, config.smokeVolumetric !== false ? 1 : 0,
      config.giSoftMatter ? 1 : 0, compose?.dim ?? 0, 0, 0
    ], 0);
    device.queue.writeBuffer(paramBuf, 0, paramData);

    const doBounce = bounce > 0.01;
    const bounceK = Math.max(8, Math.floor(baseK / 2));
    if (doBounce) {
      paramBounceData.set(paramData);
      paramBounceData[2] = bounceK;
      paramBounceData[3] = 1;
      device.queue.writeBuffer(paramBounceBuf, 0, paramBounceData);
    }

    const pass = encoder.beginComputePass({
      label: "gi:radianceSweeping",
      ...(timestampWrites ? { timestampWrites } : {})
    });
    const wgX = Math.ceil(w / 8), wgY = Math.ceil(h / 8);
    const totalIrrWG = Math.ceil((w * h * 3) / 256);

    // 1. Build medium & albedo fields.
    pass.setPipeline(buildMediumPipe);
    pass.setBindGroup(0, groups.get("buildMedium"));
    pass.dispatchWorkgroups(wgX, wgY);

    // 2. First-bounce 4-quadrant Radiance Sweeping.
    pass.setPipeline(clearIrrPipe);
    pass.setBindGroup(0, groups.get("clearIrr"));
    pass.dispatchWorkgroups(totalIrrWG);

    pass.setPipeline(sweepHPipe);
    pass.setBindGroup(0, groups.get("sweepH1"));
    pass.dispatchWorkgroups(baseK * 2);

    pass.setPipeline(sweepVPipe);
    pass.setBindGroup(0, groups.get("sweepV1"));
    pass.dispatchWorkgroups(baseK * 2);

    pass.setPipeline(resolveIrrPipe);
    pass.setBindGroup(0, groups.get("resolveIrr1"));
    pass.dispatchWorkgroups(wgX, wgY);

    // 3. Optional second-bounce diffuse global illumination.
    if (doBounce) {
      pass.setPipeline(buildBouncePipe);
      pass.setBindGroup(0, groups.get("buildBounce"));
      pass.dispatchWorkgroups(wgX, wgY);

      pass.setPipeline(clearIrrPipe);
      pass.setBindGroup(0, groups.get("clearIrr2"));
      pass.dispatchWorkgroups(totalIrrWG);

      pass.setPipeline(sweepHPipe);
      pass.setBindGroup(0, groups.get("sweepH2"));
      pass.dispatchWorkgroups(bounceK * 2);

      pass.setPipeline(sweepVPipe);
      pass.setBindGroup(0, groups.get("sweepV2"));
      pass.dispatchWorkgroups(bounceK * 2);

      pass.setPipeline(resolveIrrPipe);
      pass.setBindGroup(0, groups.get("resolveIrr2"));
      pass.dispatchWorkgroups(wgX, wgY);
    }

    // 4. Composite GI onto full-res HDR scene.
    if (compose) compose.draw(pass, { params: paramBuf, giView, sceneView, dyeView, solidView, outView, width: canvasW, height: canvasH });
    else {
      pass.setPipeline(compositePipe);
      pass.setBindGroup(0, groups.get("composite"));
      pass.dispatchWorkgroups(Math.ceil(canvasW / 8), Math.ceil(canvasH / 8));
    }
    pass.end();

    return outView;
  }

  function isActive() { return active && !!outTex; }
  function isAllocated() { return !!mediumTex; }
  function getOutputView() { return active ? outView : null; }
  function getGiView() { return active ? giView : null; }

  return { apply, isActive, isAllocated, getOutputView, getGiView };
}
