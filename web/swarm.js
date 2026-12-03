// 2.5D Houdini-grade Volumetric SDF Swarm Engine (WebGPU).
// Implements:
//   01. Analytical 4-point concave Star + organic Halo Ring SDF with multi-role grains
//   02. Live Navier-Stokes velocity advection + shear-tear + elastic SDF re-assembly
//   03. Atomic 2D density & 2.5D elevation splat grid (320x200)
//   04. Multi-scale mip pyramid for volumetric ambient occlusion & warm bounce
//   05. 20-step Beer-Lambert volumetric self-shadowing toward the movable sun + sculptural normals
//   06. Energy-conserving analytic swept-disc motion blur + macro depth-of-field bokeh

export const maxSwarmGrains = 1048576;
const SPLAT_W = 320;
const SPLAT_H = 200;

const swarmShader = `
struct SwarmParams {
  // dt, simTime, activeCount, initFlag (1 = full reseed)
  time: vec4f,
  // canvasW, canvasH, grainRadiusPx, motionBlur
  view: vec4f,
  // starRadius, haloRadius, elasticity, fluidCoupling
  physics: vec4f,
  // sunX, sunY, shadowStrength, dofStrength
  optics: vec4f,
  // opacity, palettePhase, saturation, exposure
  style: vec4f,
  // splatW, splatH, aspect (1.6), spinPhase
  grid: vec4f,
  colors: array<vec4f, 8>,
}

struct Grain {
  pos: vec2f,
  vel: vec2f,
  home: vec2f,
  role: f32,
  depth: f32,
}

@group(0) @binding(0) var<uniform> cfg: SwarmParams;
@group(0) @binding(1) var velocityTex: texture_2d<f32>;
@group(0) @binding(2) var linSampler: sampler;
@group(0) @binding(3) var<storage, read_write> grainsRW: array<Grain>;
@group(0) @binding(4) var<storage, read> grainsRO: array<Grain>;
@group(0) @binding(5) var<storage, read_write> splatAtomic: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read> splatRead: array<u32>;
@group(0) @binding(7) var outTex: texture_storage_2d<rgba16float, write>;
@group(0) @binding(8) var tex0: texture_2d<f32>;
@group(0) @binding(9) var tex1: texture_2d<f32>;
@group(0) @binding(10) var tex2: texture_2d<f32>;
@group(0) @binding(11) var tex3: texture_2d<f32>;

fn hash(i: u32) -> f32 {
  var x = i;
  x = (x ^ (x >> 16u)) * 0x7feb352du;
  x = (x ^ (x >> 15u)) * 0x846ca68bu;
  return f32(x ^ (x >> 16u)) / 4294967296.0;
}

fn toPhys(uv: vec2f) -> vec2f {
  return (uv - 0.5) * vec2f(1.6, 1.0);
}

fn toUv(q: vec2f) -> vec2f {
  return q / vec2f(1.6, 1.0) + 0.5;
}

fn sampleFluid(uv: vec2f) -> vec2f {
  let halfCell = 0.5 / vec2f(textureDimensions(velocityTex));
  let q = clamp(uv, vec2f(0.0), vec2f(1.0));
  return vec2f(
    textureSampleLevel(velocityTex, linSampler, q - vec2f(halfCell.x, 0.0), 0).x,
    textureSampleLevel(velocityTex, linSampler, q - vec2f(0.0, halfCell.y), 0).y
  ) / vec2f(320.0, 200.0);
}

// 4-point concave astroid star normalized metric: <= 1 inside star, == 1 on boundary.
fn starMetric(q: vec2f, radius: f32) -> f32 {
  let p = 0.56;
  let a = abs(q) / max(radius, 0.01);
  return pow(pow(a.x + 1e-4, p) + pow(a.y + 1e-4, p), 1.0 / p);
}

// Sculptural 4-ridge star relief height in [0, 1].
fn starRelief(q: vec2f, radius: f32) -> f32 {
  let m = starMetric(q, radius);
  let inside = clamp(1.0 - m, 0.0, 1.0);
  let a = abs(q) / max(radius, 0.01);
  let crease = 1.0 - smoothstep(0.0, 0.42, min(a.x, a.y) / max(a.x + a.y, 0.001));
  return pow(inside, 0.62) * (0.58 + 0.42 * crease);
}

// Organic breathing radius of the outer halo wreath.
fn haloWave(angle: f32, t: f32) -> f32 {
  return 0.022 * sin(3.0 * angle - t * 0.42)
       + 0.014 * cos(5.0 * angle + t * 0.31)
       + 0.009 * sin(2.0 * angle + t * 0.55);
}

// Curl-like micro turbulence so grains flow like living silk even when calm.
fn microTurbulence(q: vec2f, t: f32) -> vec2f {
  let a = q * 9.5 + vec2f(t * 0.55, -t * 0.43);
  let b = q * 19.0 + vec2f(-t * 0.71, t * 0.63);
  return vec2f(
    sin(a.y) * cos(a.x * 0.8) + 0.45 * sin(b.y + 1.3),
    -cos(a.x) * sin(a.y * 0.8) + 0.45 * cos(b.x - 0.7)
  );
}

fn spawnGrain(i: u32) -> Grain {
  let rRole = hash(i * 17u + 3u);
  let u1 = hash(i * 31u + 11u);
  let u2 = hash(i * 47u + 23u);
  let u3 = hash(i * 61u + 37u);
  let u4 = hash(i * 79u + 53u);

  let starR = 1.0;
  let haloR = 1.0;
  let pExp = 1.0 / 0.56;

  var home = vec2f(0.0);
  var role = 0.0;
  var z = 0.0;

  if (rRole < 0.38) {
    // Role 0: Dense sculpted 4-point star core (normalized to unit star radius)
    role = 0.0;
    let sx = select(-1.0, 1.0, u3 > 0.5);
    let sy = select(-1.0, 1.0, u4 > 0.5);
    let rad = pow(u1, 0.50) * starR;
    let split = u2;
    let ax = rad * pow(split, pExp);
    let ay = rad * pow(1.0 - split, pExp);
    home = vec2f(sx * ax, sy * ay);
    z = 0.20 + 0.72 * starRelief(home, 1.0) + (hash(i * 97u + 7u) - 0.5) * 0.12;
  } else if (rRole < 0.52) {
    // Role 1: Razor-crisp star contour & radiating edge filaments
    role = 1.0;
    let sx = select(-1.0, 1.0, u3 > 0.5);
    let sy = select(-1.0, 1.0, u4 > 0.5);
    let rad = (0.85 + 0.16 * u1) * starR;
    let split = u2;
    home = vec2f(sx * rad * pow(split, pExp), sy * rad * pow(1.0 - split, pExp));
    z = 0.36 + (hash(i * 101u + 19u) - 0.5) * 0.16;
  } else if (rRole < 0.94) {
    // Role 2: Lush orbiting halo wreath with organic ribbon thickness & crisp obsidian gap around the star
    role = 2.0;
    let rawAng = u1 * 6.2831853;
    let ang = rawAng + 0.16 * sin(3.0 * rawAng + 0.6) + 0.09 * cos(5.0 * rawAng - 0.4);
    let gauss = (u2 + u3 + u4 - 1.5) * 0.72;
    let tubeHalf = 0.145 + 0.055 * sin(2.0 * ang + 1.1) + 0.03 * cos(4.0 * ang);
    let r = haloR + gauss * tubeHalf;
    home = vec2f(cos(ang), sin(ang)) * r;
    z = 0.24 + 0.56 * cos(clamp(gauss * 1.45, -1.5, 1.5)) + (hash(i * 109u + 29u) - 0.5) * 0.24;
  } else {
    // Role 3: Sparse detached outer wisps & bokeh sparks (only 6% of grains)
    role = 3.0;
    let ang = u1 * 6.2831853;
    let r = haloR + 0.05 + pow(u2, 1.65) * 0.34;
    home = vec2f(cos(ang), sin(ang)) * r;
    z = (u3 - 0.5) * 1.75;
  }

  let initScale = select(cfg.physics.y, cfg.physics.x, role < 1.5);
  let uv = clamp(toUv(home * initScale), vec2f(0.002), vec2f(0.998));
  return Grain(uv, vec2f(0.0), home, role, z);
}

@compute @workgroup_size(128)
fn advanceSwarm(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let count = u32(cfg.time.z);
  if (i >= count) { return; }

  let dt = cfg.time.x;
  let t = cfg.time.y;
  if (cfg.time.w > 0.5) {
    grainsRW[i] = spawnGrain(i);
    return;
  }
  if (dt <= 0.0) { return; }

  var g = grainsRW[i];
  let q = toPhys(g.pos);
  let uFluid = sampleFluid(g.pos);
  let fPhys = uFluid * vec2f(1.6, 1.0);
  let fSpeed = length(fPhys);

  let starR = cfg.physics.x;
  let haloR = cfg.physics.y;
  let elast = cfg.physics.z;
  let coupling = cfg.physics.w;

  // Dynamic living home target (subtle organic breathing & slow halo orbital drift, scaled live by starR / haloR).
  var goal = vec2f(0.0);
  let phase = hash(i * 131u + 5u) * 6.2831853;
  if (g.role < 1.5) {
    // Gentle 4-point star breathing & subtle fibrous flow along its arms.
    let breathe = 1.0 + 0.028 * sin(t * 0.85 + phase * 0.15);
    let ang = 0.03 * sin(t * 0.35);
    let ca = cos(ang); let sa = sin(ang);
    let baseHome = g.home * starR;
    goal = vec2f(baseHome.x * ca - baseHome.y * sa, baseHome.x * sa + baseHome.y * ca) * breathe;
  } else {
    // Halo ring orbits slowly with organic curl undulation.
    let orbitSpeed = select(0.11, 0.19, g.role > 2.5);
    let ang = t * orbitSpeed * (0.75 + 0.5 * hash(i * 73u + 13u));
    let ca = cos(ang); let sa = sin(ang);
    let baseHome = g.home * haloR;
    let rot = vec2f(baseHome.x * ca - baseHome.y * sa, baseHome.x * sa + baseHome.y * ca);
    let baseAng = atan2(rot.y, rot.x);
    let waveShift = haloWave(baseAng, t);
    let rDir = rot / max(length(rot), 1e-4);
    goal = rot + rDir * waveShift;
  }

  // Shear-tear factor: strong fluid touch rips grains smoothly away from the shape,
  // then elastic attraction pulls swirling ribbons back as the fluid calms down.
  let tear = exp(-fSpeed * 3.0);
  let toGoal = goal - q;
  let distGoal = length(toGoal);

  var kSpring = 4.2 * elast;
  var kSwirl = 0.95;
  var drag = 2.8;
  if (g.role == 1.0) {
    kSpring = 5.6 * elast;
    kSwirl = 1.25;
  } else if (g.role == 2.0) {
    kSpring = 2.4 * elast;
    kSwirl = 1.45;
    drag = 2.3;
  } else if (g.role > 2.5) {
    kSpring = 0.72 * elast;
    kSwirl = 0.95;
    drag = 1.5;
  }

  // Tangential spiral-in so detached ribbons fold gracefully back instead of snapping straight.
  let tangent = vec2f(-toGoal.y, toGoal.x);
  let pull = (toGoal * kSpring + tangent * (kSwirl * min(distGoal * 2.5, 1.0))) * (0.08 + 0.92 * tear);

  // Subtle ambient curl turbulence for silky fibrous life inside the halo & star.
  let turbAmp = select(0.055, 0.022, g.role < 1.5);
  let turb = microTurbulence(q, t) * turbAmp;

  // Star interior radial repulsion for halo grains so the obsidian gap stays crisp when calm.
  var gapForce = vec2f(0.0);
  if (g.role >= 1.5) {
    let m = starMetric(q, starR * 1.18);
    if (m < 1.0 && fSpeed < 0.30) {
      let outDir = q / max(length(q), 1e-4);
      gapForce = outDir * (1.0 - m) * 2.6 * tear;
    }
  }

  // Fluid velocity coupling: grains pick up Navier-Stokes velocity immediately!
  var vPhys = g.vel * vec2f(1.6, 1.0);
  let fluidAccel = (fPhys * (1.55 * coupling) - vPhys) * (6.0 * coupling);
  vPhys += (pull + turb + gapForce + fluidAccel) * dt;
  vPhys *= exp(-drag * dt);

  // Clamp extreme speeds to stay rock-stable on violent bursts.
  let maxSpd = 2.4;
  let spd = length(vPhys);
  if (spd > maxSpd) { vPhys *= maxSpd / spd; }

  let nextQ = q + vPhys * dt;
  // Soft bounce inside domain bounds.
  var nextUv = toUv(nextQ);
  if (nextUv.x < 0.002 || nextUv.x > 0.998) { vPhys.x *= -0.5; nextUv.x = clamp(nextUv.x, 0.002, 0.998); }
  if (nextUv.y < 0.002 || nextUv.y > 0.998) { vPhys.y *= -0.5; nextUv.y = clamp(nextUv.y, 0.002, 0.998); }

  g.pos = nextUv;
  g.vel = vPhys / vec2f(1.6, 1.0);

  // Update 2.5D virtual depth for sculptural relief & shallow macro depth-of-field.
  var targetZ = 0.0;
  if (g.role < 1.5) {
    targetZ = 0.16 + 0.64 * starRelief(nextQ, starR) - min(distGoal * 1.6, 0.65);
  } else if (g.role < 2.5) {
    let radOff = (length(nextQ) - haloR) / 0.11;
    targetZ = 0.38 * cos(clamp(radOff * 1.35, -1.5, 1.5)) + 0.28 * sin(phase + t * 0.7) - min(spd * 0.45, 0.55);
  } else {
    targetZ = 0.75 * sin(phase + t * 0.9) + clamp(spd * 0.5 - 0.2, -0.5, 0.6);
  }
  g.depth = mix(g.depth, clamp(targetZ, -1.0, 1.0), min(1.0, dt * 4.5));

  grainsRW[i] = g;
}

// Pass 03: Clear atomic density splat buffer.
@compute @workgroup_size(256)
fn clearSplat(@builtin(global_invocation_id) id: vec3u) {
  let total = u32(cfg.grid.x) * u32(cfg.grid.y) * 4u;
  if (id.x >= total) { return; }
  atomicStore(&splatAtomic[id.x], 0u);
}

// Pass 03: Atomic 2D splat of all grains into 320x200 density + height + star + speed grid.
@compute @workgroup_size(128)
fn splatGrains(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(cfg.time.z)) { return; }
  let g = grainsRO[i];
  let w = u32(cfg.grid.x);
  let h = u32(cfg.grid.y);
  let gx = u32(clamp(g.pos.x * cfg.grid.x, 0.0, cfg.grid.x - 1.0));
  let gy = u32(clamp(g.pos.y * cfg.grid.y, 0.0, cfg.grid.y - 1.0));
  let base = (gy * w + gx) * 4u;
  let wDens = select(48u, 72u, g.role < 1.5);
  let zNorm = u32(clamp((g.depth * 0.5 + 0.5) * f32(wDens), 0.0, 255.0));
  let starW = select(0u, wDens, g.role < 1.5);
  let spd = u32(clamp(length(g.vel * vec2f(1.6, 1.0)) * 96.0, 0.0, 255.0));
  atomicAdd(&splatAtomic[base + 0u], wDens);
  atomicAdd(&splatAtomic[base + 1u], zNorm);
  atomicAdd(&splatAtomic[base + 2u], starW);
  atomicAdd(&splatAtomic[base + 3u], spd);
}

fn loadSplat(p: vec2i, w: i32, h: i32) -> vec4f {
  let cp = clamp(p, vec2i(0), vec2i(w - 1, h - 1));
  let base = u32((cp.y * w + cp.x) * 4);
  return vec4f(
    f32(splatRead[base + 0u]),
    f32(splatRead[base + 1u]),
    f32(splatRead[base + 2u]),
    f32(splatRead[base + 3u])
  );
}

// Convert atomic splat grid into smooth 3x3 filtered optical density & relief height texture.
@compute @workgroup_size(8, 8)
fn resolveDensity(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(outTex);
  if (any(id.xy >= dims)) { return; }
  let p = vec2i(id.xy);
  let w = i32(dims.x);
  let h = i32(dims.y);
  var acc = vec4f(0.0);
  // Smooth 3x3 Gaussian tent filter eliminates grid aliasing.
  for (var dy = -1; dy <= 1; dy++) {
    let wy = select(1.0, 2.0, dy == 0);
    for (var dx = -1; dx <= 1; dx++) {
      let wx = select(1.0, 2.0, dx == 0);
      acc += loadSplat(p + vec2i(dx, dy), w, h) * (wx * wy);
    }
  }
  acc /= 16.0;
  // Normalize density relative to active particle count so lighting stays balanced at 260k..1M grains.
  let countScale = 262144.0 / max(cfg.time.z, 32000.0);
  let rawD = acc.x * (countScale / 920.0);
  let density = clamp(log2(1.0 + rawD * 1.25) * 0.55, 0.0, 1.65);
  let meanZ = select(0.0, acc.y / max(acc.x, 1.0), acc.x > 0.5);
  let starFrac = select(0.0, acc.z / max(acc.x, 1.0), acc.x > 0.5);
  let meanSpd = select(0.0, acc.w / max(acc.x, 1.0), acc.x > 0.5);
  textureStore(outTex, id.xy, vec4f(density, meanZ, starFrac, meanSpd));
}

// Mip downsample for multi-scale occlusion & warm bounce.
@compute @workgroup_size(8, 8)
fn downsampleDensity(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(outTex);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let o = 0.35 / vec2f(dims);
  let s = 0.25 * (
    textureSampleLevel(tex0, linSampler, uv + vec2f(o.x, o.y), 0) +
    textureSampleLevel(tex0, linSampler, uv + vec2f(-o.x, o.y), 0) +
    textureSampleLevel(tex0, linSampler, uv + vec2f(o.x, -o.y), 0) +
    textureSampleLevel(tex0, linSampler, uv + vec2f(-o.x, -o.y), 0)
  );
  textureStore(outTex, id.xy, s);
}

// Passes 04 & 05: Volumetric Beer-Lambert self-shadowing + multi-scale AO + warm single scattering + 2.5D relief normal.
@compute @workgroup_size(8, 8)
fn computeLighting(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(outTex);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let texel = 1.0 / vec2f(dims);

  let d0 = textureSampleLevel(tex0, linSampler, uv, 0);
  let d1 = textureSampleLevel(tex1, linSampler, uv, 0);
  let d2 = textureSampleLevel(tex2, linSampler, uv, 0);
  let d3 = textureSampleLevel(tex3, linSampler, uv, 0);

  // 2.5D sculptural relief normal from density + height gradient (Pass 02).
  let hL = textureSampleLevel(tex0, linSampler, uv - vec2f(texel.x * 2.0, 0.0), 0);
  let hR = textureSampleLevel(tex0, linSampler, uv + vec2f(texel.x * 2.0, 0.0), 0);
  let hT = textureSampleLevel(tex0, linSampler, uv - vec2f(0.0, texel.y * 2.0), 0);
  let hB = textureSampleLevel(tex0, linSampler, uv + vec2f(0.0, texel.y * 2.0), 0);
  let grad = vec2f(
    (hR.x - hL.x) * 0.45 + (hR.y - hL.y) * 1.6,
    (hB.x - hT.x) * 0.45 + (hB.y - hT.y) * 1.6
  );
  let normal = normalize(vec3f(-grad * 4.4, 1.0));

  // Directional/point light vector toward Sillage's movable sun.
  let lightUv = cfg.optics.xy;
  let toLightUv = lightUv - uv;
  let lightDist = max(length(toLightUv * vec2f(1.6, 1.0)), 0.08);
  let lightDir2D = normalize(toLightUv * vec2f(1.6, 1.0));
  let lightDir3D = normalize(vec3f(lightDir2D * 0.72, 0.69));

  // 20-step 2.5D height-aware Beer-Lambert volumetric self-shadow raymarch (Pass 04).
  // Progressively expanding steps: fine resolution near crevices, long reach across the star-to-halo gap!
  let dirUv = lightDir2D / vec2f(1.6, 1.0);
  let jitter = fract(52.9829189 * fract(dot(vec2f(id.xy), vec2f(0.06711056, 0.00583715))));
  let currZ = d0.y;
  var tau = 0.0;
  for (var s = 1u; s <= 20u; s++) {
    let u = (f32(s) - 0.5 + jitter * 0.6) / 20.0;
    let dist = (0.012 + 0.44 * u * u);
    let sampleUv = uv + dirUv * dist;
    if (any(sampleUv < vec2f(0.0)) || any(sampleUv > vec2f(1.0))) { break; }
    let samp = select(
      select(textureSampleLevel(tex2, linSampler, sampleUv, 0), textureSampleLevel(tex1, linSampler, sampleUv, 0), s <= 13u),
      textureSampleLevel(tex0, linSampler, sampleUv, 0),
      s <= 7u
    );
    // Elevated ridges catch direct light while casting dramatic 2.5D shadows onto valleys & far halo!
    let rayZ = currZ + dist * 0.62;
    let heightGate = 0.24 + 0.76 * smoothstep(-0.22, 0.14, samp.y - rayZ);
    let stepWeight = 0.075 + 0.14 * u;
    tau += min(samp.x, 1.35) * heightGate * stepWeight * cfg.optics.z;
  }
  let shadowTrans = clamp(exp(-tau * 1.32), 0.06, 1.0);

  // Multi-scale ambient occlusion (Pass 05): deep pockets darken into velvety obsidian-plum.
  let multiRho = d0.x * 0.22 + d1.x * 0.34 + d2.x * 0.26 + d3.x * 0.18;
  let ao = clamp(exp(-multiRho * 0.62 * cfg.optics.z), 0.20, 1.0);

  // Warm single scattering (Beer-Powder curve): translucent rims & wispy filaments glow warm ruby-rose.
  let powder = 1.0 - exp(-d0.x * 2.6);
  let scatter = shadowTrans * (0.28 + 0.72 * powder) * exp(-tau * 0.35) + exp(-tau * 0.52) * 0.34 * (1.0 - ao);

  // Directional sculptural key light + subtle ridge sheen.
  let ndotl = clamp(dot(normal, lightDir3D) * 0.72 + 0.28, 0.0, 1.0);
  let halfVec = normalize(lightDir3D + vec3f(0.0, 0.0, 1.0));
  let spec = pow(max(0.0, dot(normal, halfVec)), 16.0) * shadowTrans * smoothstep(0.15, 0.75, d0.x);

  let direct = clamp(shadowTrans * ndotl * (1.16 - 0.24 * clamp(lightDist, 0.0, 1.2)), 0.0, 1.35);
  textureStore(outTex, id.xy, vec4f(direct, ao, clamp(scatter, 0.0, 1.3), clamp(spec, 0.0, 1.2)));
}

fn spectrum(phase: f32) -> vec3f {
  let u = fract(phase) * 8.0;
  let i = u32(u);
  return mix(cfg.colors[i].rgb, cfg.colors[(i + 1u) % 8u].rgb, smoothstep(0.0, 1.0, fract(u)));
}

struct VSOut {
  @builtin(position) pos: vec4f,
  @location(0) local: vec2f, // x along capsule [-halfLen-r, +halfLen+r] normalized, y across [-1, 1]
  @location(1) halfSpan: f32, // half segment length in units of radius
  @location(2) color: vec4f,
  @location(3) softness: f32,
}

// Passes 06 & 07: Analytic swept-disc motion blur + macro depth-of-field bokeh.
@vertex
fn spriteSwarm(@builtin(vertex_index) vIdx: u32, @builtin(instance_index) i: u32) -> VSOut {
  let g = grainsRO[i];
  let corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  let corner = corners[vIdx];

  let aspect = cfg.view.x / cfg.view.y;
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));

  // Sample volumetric lighting & density at grain position.
  let lit = textureSampleLevel(tex0, linSampler, clamp(g.pos, vec2f(0.0), vec2f(1.0)), 0);
  let dens = textureSampleLevel(tex1, linSampler, clamp(g.pos, vec2f(0.0), vec2f(1.0)), 0);
  let direct = lit.x;
  let ao = lit.y;
  let scatter = lit.z;
  let spec = lit.w;

  // Compute swept-disc motion streak in pixels (Pass 06).
  let velPx = g.vel * cfg.view.xy / scale * (0.024 * cfg.view.w);
  let speedPx = length(velPx);
  let maxStretch = cfg.view.z * 9.5;
  let stretchPx = min(speedPx, maxStretch);
  let axis = select(vec2f(1.0, 0.0), velPx / max(speedPx, 1e-5), speedPx > 0.01);
  let perp = vec2f(-axis.y, axis.x);

  // Shallow macro depth-of-field (Pass 07): crisp hair-fine velvet core, dreamy bokeh on outer wisps & ejected sparks.
  let focusZ = 0.56;
  let isOuter = g.role > 2.5;
  let rawCoc = abs(g.depth - focusZ) * cfg.optics.w;
  let coc = select(min(rawCoc * 0.72, 0.65), min(rawCoc * 2.1, 2.2), isOuter);
  let grainJitter = 0.68 + 0.56 * hash(i * 43u + 19u);
  let baseRadius = cfg.view.z * grainJitter * select(0.88, 0.78, g.role < 1.5);
  let radius = min(baseRadius + coc * cfg.view.z * 1.15, select(2.6, 5.2, isOuter) * max(1.0, cfg.view.z));
  let halfSpan = (0.5 * stretchPx) / max(radius, 0.25);

  let offsetPx = axis * (corner.x * (0.5 * stretchPx + radius)) + perp * (corner.y * radius);
  let pxUv = g.pos + offsetPx * scale / cfg.view.xy;
  let ndc = (pxUv - 0.5) * vec2f(2.0, -2.0) / scale;

  // Houdini crimson-velvet & warm subsurface palette shading driven by real 2.5D self-shadow, AO & scatter!
  let hGrain = hash(i * 59u + 7u);
  let phaseBase = cfg.style.y;
  let shadowCol = spectrum(phaseBase + 0.03 + 0.05 * hGrain) * 0.34;
  let bodyCol = spectrum(phaseBase + 0.20 + 0.14 * hGrain + 0.04 * select(0.0, 1.0, g.role >= 1.5));
  let scatterCol = spectrum(phaseBase + 0.44 + 0.12 * hGrain);
  let hiCol = mix(spectrum(phaseBase + 0.68), vec3f(1.0, 0.88, 0.84), 0.35);

  let velNorm = smoothstep(0.06, 0.85, length(g.vel * vec2f(1.6, 1.0)));
  // Rich obsidian-plum crevices, saturated ruby velvet body, luminous rose-coral scatter, sculpted ridge highlight.
  var col = shadowCol * (0.42 + 0.58 * ao);
  col += bodyCol * (0.24 * ao + 0.92 * direct * (0.38 + 0.62 * ao));
  col += scatterCol * (0.52 * scatter * (0.38 + 0.62 * velNorm));
  col += hiCol * (0.58 * spec + 0.32 * velNorm * direct);

  // Star 4-ridge sculptural luminescence & delicate outer spark embers.
  if (g.role < 1.5) {
    let q = toPhys(g.pos);
    let relief = starRelief(q, cfg.physics.x);
    col = col * (0.85 + 0.45 * relief) + bodyCol * (0.28 * relief * direct) + hiCol * (0.24 * relief * relief * (0.35 + 0.65 * direct));
  } else if (isOuter) {
    col = mix(col, scatterCol * 1.15 + hiCol * 0.25, 0.45 + 0.35 * velNorm);
  }

  // Apply saturation & exposure.
  let lum = dot(col, vec3f(0.24, 0.57, 0.19));
  col = max(mix(vec3f(lum), col, cfg.style.z) * cfg.style.w, vec3f(0.0));

  // Energy conservation across motion stretch AND bokeh blur!
  let dofAtten = 1.0 / (1.0 + coc * coc * 1.15);
  let stretchAtten = 1.0 / (1.0 + halfSpan * 0.48);
  let densBoost = mix(0.88, 1.12, smoothstep(0.0, 1.2, dens.x));
  let roleAlpha = select(1.0, 0.55, isOuter);
  let alpha = clamp(cfg.style.x * roleAlpha * dofAtten * stretchAtten * densBoost * (0.72 + 0.28 * hGrain), 0.015, 0.92);

  let softness = clamp(0.30 + coc * 0.32, 0.26, 0.90);
  let local = vec2f(corner.x * (halfSpan + 1.0), corner.y);
  return VSOut(vec4f(ndc, 0.0, 1.0), local, halfSpan, vec4f(col, alpha), softness);
}

@fragment
fn paintSwarm(s: VSOut) -> @location(0) vec4f {
  // Exact analytic capsule SDF for swept disc!
  let cx = clamp(s.local.x, -s.halfSpan, s.halfSpan);
  let d = length(vec2f(s.local.x - cx, s.local.y));
  let edge = 1.0 - smoothstep(1.0 - s.softness, 1.0, d);
  let a = s.color.a * edge;
  if (a < 0.002) { discard; }
  return vec4f(s.color.rgb, a);
}
`;

export async function makeSwarm(device, format) {
  const module = device.createShaderModule({ label: "Essaim 2.5D SDF", code: swarmShader });
  const diag = await module.getCompilationInfo();
  const errs = diag.messages.filter(m => m.type === "error");
  if (errs.length) throw Error("swarm.wgsl: " + errs.map(e => e.lineNum + " · " + e.message).join("\n"));

  const [advancePipe, clearPipe, splatPipe, resolvePipe, downPipe, lightPipe, renderPipe] = await Promise.all([
    device.createComputePipelineAsync({ label: "advanceSwarm", layout: "auto", compute: { module, entryPoint: "advanceSwarm" } }),
    device.createComputePipelineAsync({ label: "clearSplat", layout: "auto", compute: { module, entryPoint: "clearSplat" } }),
    device.createComputePipelineAsync({ label: "splatGrains", layout: "auto", compute: { module, entryPoint: "splatGrains" } }),
    device.createComputePipelineAsync({ label: "resolveDensity", layout: "auto", compute: { module, entryPoint: "resolveDensity" } }),
    device.createComputePipelineAsync({ label: "downsampleDensity", layout: "auto", compute: { module, entryPoint: "downsampleDensity" } }),
    device.createComputePipelineAsync({ label: "computeLighting", layout: "auto", compute: { module, entryPoint: "computeLighting" } }),
    device.createRenderPipelineAsync({
      label: "drawSwarm",
      layout: "auto",
      vertex: { module, entryPoint: "spriteSwarm" },
      fragment: {
        module,
        entryPoint: "paintSwarm",
        targets: [{
          format,
          blend: {
            color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
            alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }
          }
        }]
      }
    })
  ]);

  const paramBuf = device.createBuffer({ size: 224, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const paramData = new Float32Array(56);
  const sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });

  // Fixed 320x200 density/lighting pyramid (tiny VRAM footprint ~2.5 MB total!).
  const splatBuf = device.createBuffer({
    label: "swarmSplatAtomic",
    size: SPLAT_W * SPLAT_H * 4 * 4,
    usage: GPUBufferUsage.STORAGE
  });

  const mipSizes = [
    [SPLAT_W, SPLAT_H],
    [SPLAT_W >> 1, SPLAT_H >> 1],
    [SPLAT_W >> 2, SPLAT_H >> 2],
    [SPLAT_W >> 3, SPLAT_H >> 3]
  ];
  const densityTex = mipSizes.map(([w, h], idx) =>
    device.createTexture({
      label: `swarmDensity${idx}`,
      size: [w, h],
      format: "rgba16float",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
    })
  );
  const densityViews = densityTex.map(t => t.createView());
  const lightTex = device.createTexture({
    label: "swarmLightGrid",
    size: [SPLAT_W, SPLAT_H],
    format: "rgba16float",
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
  });
  const lightView = lightTex.createView();

  const clearBg = device.createBindGroup({
    layout: clearPipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: paramBuf } },
      { binding: 5, resource: { buffer: splatBuf } }
    ]
  });
  const resolveBg = device.createBindGroup({
    layout: resolvePipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: paramBuf } },
      { binding: 6, resource: { buffer: splatBuf } },
      { binding: 7, resource: densityViews[0] }
    ]
  });
  const downBgs = [0, 1, 2].map(i =>
    device.createBindGroup({
      layout: downPipe.getBindGroupLayout(0),
      entries: [
        { binding: 2, resource: sampler },
        { binding: 7, resource: densityViews[i + 1] },
        { binding: 8, resource: densityViews[i] }
      ]
    })
  );
  const lightBg = device.createBindGroup({
    layout: lightPipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: paramBuf } },
      { binding: 2, resource: sampler },
      { binding: 7, resource: lightView },
      { binding: 8, resource: densityViews[0] },
      { binding: 9, resource: densityViews[1] },
      { binding: 10, resource: densityViews[2] },
      { binding: 11, resource: densityViews[3] }
    ]
  });

  let grainBuf = null;
  let capacity = 0;
  let activeCount = 0;
  let initialized = false;
  let splatBg = null;
  let renderBg = null;
  let advanceBgs = new WeakMap();

  function ensureCapacity(count) {
    if (grainBuf && count <= capacity) return false;
    capacity = count > 524288 ? maxSwarmGrains : 524288;
    grainBuf = device.createBuffer({
      label: "swarmGrains",
      size: capacity * 32,
      usage: GPUBufferUsage.STORAGE
    });
    splatBg = device.createBindGroup({
      layout: splatPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 4, resource: { buffer: grainBuf } },
        { binding: 5, resource: { buffer: splatBuf } }
      ]
    });
    renderBg = device.createBindGroup({
      layout: renderPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 2, resource: sampler },
        { binding: 4, resource: { buffer: grainBuf } },
        { binding: 8, resource: lightView },
        { binding: 9, resource: densityViews[0] }
      ]
    });
    advanceBgs = new WeakMap();
    initialized = false;
    return true;
  }

  function update(pass, velocityView, config, dt, time, reset, canvas, colors) {
    const enabled = !!config.swarm;
    if (!enabled) {
      activeCount = 0;
      return;
    }
    const defaultCount = config.quality === "eco" ? 131072 : config.quality === "ultra" ? 524288 : 262144;
    const count = Math.min(maxSwarmGrains, Math.max(32000, Math.floor(config.swarmCount || defaultCount)));
    const reallocated = ensureCapacity(count);
    const shouldInit = reset || reallocated || !initialized || count > activeCount;
    activeCount = count;
    initialized = true;

    const pxScale = canvas.width / (canvas.clientWidth || canvas.width);
    const grainRadius = (config.particleSize ?? 1.05) * pxScale;
    const motionBlur = config.swarmBlur ?? 1.4;
    const starRadius = config.swarmStarSize ?? 0.175;
    const haloRadius = config.swarmHaloSize ?? Math.min(0.42, starRadius * 1.74);
    const elasticity = config.swarmElasticity ?? 1.0;
    const coupling = config.swarmCoupling ?? 1.35;
    const sunX = config.sunX ?? 0.74;
    const sunY = config.sunY ?? 0.24;
    const shadowStrength = config.swarmShadow ?? 1.15;
    const dofStrength = config.swarmDof ?? 0.75;
    const opacity = config.particleOpacity ?? 0.52;
    const phase = (config.phase ?? 0) / 360;
    const saturation = config.saturation ?? 1.05;
    const exposure = config.exposure ?? 1.05;

    paramData.set([
      dt, time, count, shouldInit ? 1 : 0,
      canvas.width, canvas.height, grainRadius, motionBlur,
      starRadius, haloRadius, elasticity, coupling,
      sunX, sunY, shadowStrength, dofStrength,
      opacity, phase, saturation, exposure,
      SPLAT_W, SPLAT_H, 1.6, 0
    ]);
    paramData.set(colors, 24);
    device.queue.writeBuffer(paramBuf, 0, paramData);

    if (!advanceBgs.has(velocityView)) {
      advanceBgs.set(velocityView, device.createBindGroup({
        layout: advancePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 1, resource: velocityView },
          { binding: 2, resource: sampler },
          { binding: 3, resource: { buffer: grainBuf } }
        ]
      }));
    }

    // 1. Advance 512k grains (or seed Star + Halo on init)
    if (shouldInit || dt > 0) {
      pass.setPipeline(advancePipe);
      pass.setBindGroup(0, advanceBgs.get(velocityView));
      pass.dispatchWorkgroups(Math.ceil(count / 128));
    }

    // 2. Clear & atomic splat into 320x200 density/elevation grid
    pass.setPipeline(clearPipe);
    pass.setBindGroup(0, clearBg);
    pass.dispatchWorkgroups(Math.ceil((SPLAT_W * SPLAT_H * 4) / 256));

    pass.setPipeline(splatPipe);
    pass.setBindGroup(0, splatBg);
    pass.dispatchWorkgroups(Math.ceil(count / 128));

    // 3. Resolve smooth optical density & relief height
    pass.setPipeline(resolvePipe);
    pass.setBindGroup(0, resolveBg);
    pass.dispatchWorkgroups(Math.ceil(SPLAT_W / 8), Math.ceil(SPLAT_H / 8));

    // 4. Build 3-level mip pyramid for multi-scale occlusion & warm bounce
    pass.setPipeline(downPipe);
    for (let i = 0; i < 3; i++) {
      const [mw, mh] = mipSizes[i + 1];
      pass.setBindGroup(0, downBgs[i]);
      pass.dispatchWorkgroups(Math.ceil(mw / 8), Math.ceil(mh / 8));
    }

    // 5. Compute Beer-Lambert volumetric self-shadows + AO + warm scatter + 2.5D relief lighting
    pass.setPipeline(lightPipe);
    pass.setBindGroup(0, lightBg);
    pass.dispatchWorkgroups(Math.ceil(SPLAT_W / 8), Math.ceil(SPLAT_H / 8));
  }

  function draw(pass) {
    if (!activeCount || !renderBg) return;
    pass.setPipeline(renderPipe);
    pass.setBindGroup(0, renderBg);
    pass.draw(6, activeCount);
  }

  return { update, draw, isActive: () => activeCount > 0 };
}
