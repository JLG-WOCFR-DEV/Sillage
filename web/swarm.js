// Universal 2.5D Houdini-grade Volumetric SDF & CDF Swarm Engine (WebGPU).
// Implements:
//   01. 7 live shapes: Star+Halo, 2.5D Tilted Torus, Keplerian Galaxy Spiral, Polar Rose,
//       Live Text (CPU EDT 2D + separable 2D CDF), SVG/PNG Logo (EDT + CDF + RGBA color tint),
//       and 100% GPU Live Webcam Silhouette (Sobel + EMA + parallel Hillis-Steele prefix-scan CDF)
//   02. Smooth staggered organic morphing with tangential swirlArc & zero mid-morph snapping
//   03. Live Navier-Stokes velocity advection + shear-tear + elastic shape re-assembly
//   04. Atomic 2D density & 2.5D elevation splat grid (320x200)
//   05. Multi-scale mip pyramid for volumetric ambient occlusion & warm bounce
//   06. 20-step Beer-Lambert volumetric self-shadowing toward the movable sun + sculptural normals
//   07. Energy-conserving analytic swept-disc motion blur + macro depth-of-field bokeh

import { buildTextShape, buildLogoShape, parseObjMesh, buildDefaultObjMesh, sampleObjGoals, SHAPE_W, SHAPE_H } from "./swarm-shapes.js";

export const maxSwarmGrains = 1048576;
const SPLAT_W = 320;
const SPLAT_H = 200;
const CAM_W = 160;
const CAM_H = 100;

const SHAPE_IDS = {
  star: 0,
  torus: 1,
  galaxy: 2,
  rose: 3,
  text: 4,
  logo: 5,
  webcam: 6,
  knot: 7,
  obj: 8
};

const swarmShader = `
struct SwarmParams {
  // 0..3: dt, simTime, grainCount, initFlag (1 = full reseed, 2 = capture mid-morph home)
  time: vec4f,
  // 4..7: canvasW, canvasH, grainRadiusPx, motionBlur
  view: vec4f,
  // 8..11: starRadius, haloRadius, elasticity, fluidCoupling
  physics: vec4f,
  // 12..15: sunX, sunY, shadowStrength, dofStrength
  optics: vec4f,
  // 16..19: opacity, palettePhase, saturation, exposure
  style: vec4f,
  // 20..23: splatW, splatH, aspect (1.6), camEdgeWeight
  grid: vec4f,
  // 24..55: 8 palette colors
  colors: array<vec4f, 8>,
  // 56..59: shapeId (0..6), morphProgress (0..1), morphSpeed, shapeParam
  morph: vec4f,
  // 60..63: hasGoalBuf (0/1), hasTintTex (0/1), camThreshold, colorMix
  shapeOpt: vec4f,
  // 64..67: camYawRad, camPitchRad, depthScale, vol25dEnabled (0/1)
  cam3d: vec4f,
}

struct Grain {
  pos: vec2f,
  vel: vec2f,
  home: vec2f,
  role: f32,
  depth: f32,
}

struct GoalSample {
  dstPos: vec2f,
  dstDepth: f32,
  roleWeight: f32,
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
@group(0) @binding(12) var<storage, read_write> goalRW: array<GoalSample>;
@group(0) @binding(13) var<storage, read> goalRO: array<GoalSample>;
@group(0) @binding(14) var<storage, read> cdfRowRO: array<f32>;
@group(0) @binding(15) var<storage, read> cdfColRO: array<f32>;
@group(0) @binding(16) var<storage, read> cdfReliefRO: array<f32>;
@group(0) @binding(17) var<storage, read_write> camPdfRW: array<f32>;
@group(0) @binding(18) var<storage, read_write> camReliefRW: array<f32>;
@group(0) @binding(19) var<storage, read_write> camRowSumsRW: array<f32>;
@group(0) @binding(20) var<storage, read_write> binHistRW: array<atomic<u32>>;
@group(0) @binding(21) var<storage, read_write> binOffRW: array<atomic<u32>>;
@group(0) @binding(22) var<storage, read_write> sortedIdxRW: array<u32>;
@group(0) @binding(23) var<storage, read> sortedIdxRO: array<u32>;

var<workgroup> rowScanA: array<f32, 256>;
var<workgroup> rowScanB: array<f32, 256>;
var<workgroup> margScanA: array<f32, 128>;
var<workgroup> margScanB: array<f32, 128>;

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

fn rot2(v: vec2f, ang: f32) -> vec2f {
  let c = cos(ang);
  let s = sin(ang);
  return vec2f(v.x * c - v.y * s, v.x * s + v.y * c);
}

// A place outside the picture comes back inside, as in a mirror. Stopped at the edge, the dust piled up in a line there.
fn fold(p: vec2f) -> vec2f {
  let edge = vec2f(0.796, 0.496);
  return clamp(sign(p) * (edge - abs(edge - abs(p))), -edge, edge);
}

// 2.5D tilted perspective camera projection: rotates (q.x, q.y, z) by (camYaw, camPitch)
// with gentle perspective foreshortening. Returns (projX, projY, viewZ).
fn project3d(q: vec2f, depthNorm: f32) -> vec3f {
  let yaw = cfg.cam3d.x;
  let pitch = cfg.cam3d.y;
  let z = depthNorm * (0.24 * cfg.cam3d.z);
  let cy = cos(yaw);
  let sy = sin(yaw);
  let x1 = q.x * cy + z * sy;
  let z1 = -q.x * sy + z * cy;
  let cp = cos(pitch);
  let sp = sin(pitch);
  let y2 = q.y * cp - z1 * sp;
  let z2 = q.y * sp + z1 * cp;
  let persp = 1.0 / max(1.0 - z2 * 0.42, 0.55);
  return vec3f(x1 * persp, y2 * persp, z2);
}

fn depthBinOf(zView: f32) -> u32 {
  let norm = clamp((zView + 0.48) / 0.96, 0.0, 0.9999);
  return min(15u, u32(norm * 16.0));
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

// High-precision R2 quasi-random low-discrepancy pair in (0, 1) for up to 1M+ grains.
fn r2Coord(i: u32) -> vec2f {
  let lo = f32(i & 0xFFFFu);
  let hi = f32(i >> 16u);
  let u0 = fract(0.5 + lo * 0.754877666 + hi * 0.66275514);
  let u1 = fract(0.5 + lo * 0.569840291 + hi * 0.05331085);
  return clamp(vec2f(u0, u1), vec2f(1e-6), vec2f(0.999999));
}

// Analytical geometric goal generator for shapes 0..3 (dispatched ONLY when shape/param changes).
@compute @workgroup_size(128)
fn buildGeoGoals(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(cfg.time.z)) { return; }

  let shapeId = i32(cfg.morph.x + 0.5);
  let shapeParam = cfg.morph.w;
  let rRole = hash(i * 17u + 3u);
  let u1 = hash(i * 31u + 11u);
  let u2 = hash(i * 47u + 23u);
  let u3 = hash(i * 61u + 37u);
  let u4 = hash(i * 79u + 53u);

  var dstPos = vec2f(0.0);
  var dstDepth = 0.0;
  var roleW = 0.0;

  if (shapeId == 1) {
    // Shape 1: 2.5D Tilted Torus / Ring (tilt = 32 deg, front-over-back depth & bokeh).
    let majorR = clamp(cfg.physics.y * 1.08, 0.24, 0.39);
    let tubeFrac = clamp(shapeParam, 0.15, 0.54);
    let minorR = majorR * tubeFrac;
    let tilt = 0.55850536; // 32 degrees in radians
    let ct = cos(tilt);
    let st = sin(tilt);
    let roll = -0.22;

    if (rRole < 0.74) {
      // Sculpted volumetric torus body
      roleW = 0.0;
      let uAng = u1 * 6.2831853;
      let vAng = u2 * 6.2831853;
      let shellR = minorR * (0.58 + 0.42 * sqrt(u3));
      let ringR = majorR + shellR * cos(vAng);
      let tx = ringR * cos(uAng);
      let ty = ringR * sin(uAng);
      let tz = shellR * sin(vAng);
      let py = ty * ct - tz * st;
      let pz = ty * st + tz * ct;
      dstPos = rot2(vec2f(tx, py), roll);
      let zTube = sin(vAng) * ct;
      let zTilt = pz / max(majorR * st + minorR * ct, 0.05);
      dstDepth = clamp(0.18 + 0.52 * zTilt + 0.34 * zTube + (u4 - 0.5) * 0.10, -0.95, 1.0);
    } else if (rRole < 0.91) {
      // Luminous braided contour filaments around the torus surface
      roleW = 1.0;
      let uAng = u1 * 6.2831853;
      let strand = floor(u2 * 4.0) * 1.5707963;
      let vAng = uAng * 3.0 + strand + (u3 - 0.5) * 0.22;
      let shellR = minorR * (0.94 + 0.08 * u4);
      let ringR = majorR + shellR * cos(vAng);
      let tx = ringR * cos(uAng);
      let ty = ringR * sin(uAng);
      let tz = shellR * sin(vAng);
      let py = ty * ct - tz * st;
      let pz = ty * st + tz * ct;
      dstPos = rot2(vec2f(tx, py), roll);
      let zTube = sin(vAng) * ct;
      let zTilt = pz / max(majorR * st + minorR * ct, 0.05);
      dstDepth = clamp(0.28 + 0.48 * zTilt + 0.36 * zTube, -0.95, 1.0);
    } else {
      // Sparse outer bokeh sparks hovering around the tilted plane
      roleW = 3.0;
      let uAng = u1 * 6.2831853;
      let rad = majorR + minorR + 0.03 + pow(max(u2, 1e-6), 1.5) * 0.24;
      let tx = rad * cos(uAng);
      let ty = rad * sin(uAng) * ct + (u3 - 0.5) * 0.14;
      dstPos = rot2(vec2f(tx, ty), roll);
      dstDepth = (u4 - 0.5) * 1.75;
    }
  } else if (shapeId == 2) {
    // Shape 2: Logarithmic Galaxy Spiral (2..5 arms + Gaussian transverse spread + 2.5D central dome bulge).
    let nArms = clamp(round(shapeParam), 2.0, 5.0);
    let maxR = clamp(cfg.physics.y * 1.48, 0.34, 0.52);
    let windK = 2.55;
    let r0 = 0.042;
    let diskTilt = 0.78;
    let diskRoll = -0.24;

    if (rRole < 0.23) {
      // Luminous 2.5D central galactic dome bulge
      roleW = 0.0;
      let ang = u1 * 6.2831853;
      let r = 0.135 * pow(max(u2, 1e-6), 0.68);
      let p = vec2f(cos(ang), sin(ang)) * r;
      dstPos = rot2(vec2f(p.x, p.y * diskTilt), diskRoll);
      let dome = exp(-(r * r) / (0.095 * 0.095));
      dstDepth = clamp(0.24 + 0.74 * dome + (u3 - 0.5) * 0.12, -0.8, 1.0);
    } else if (rRole < 0.74) {
      // Sculpted logarithmic spiral arms with transverse Gaussian dispersion
      roleW = 1.0;
      let armIdx = floor(u1 * nArms);
      let r = r0 + pow(max(u2, 1e-6), 0.78) * (maxR - r0);
      let baseTheta = windK * log(max(r / r0, 1.0)) + (armIdx * 6.2831853) / nArms;
      let gauss = (u3 + u4 + hash(i * 97u + 7u) - 1.5) * 0.72;
      let armSpread = 0.14 + 0.28 * (r / maxR);
      let theta = baseTheta + gauss * armSpread;
      let p = vec2f(cos(theta), sin(theta)) * r;
      dstPos = rot2(vec2f(p.x, p.y * diskTilt), diskRoll);
      let bulge = exp(-(r * r) / (0.20 * 0.20));
      let ridge = exp(-gauss * gauss * 2.2);
      dstDepth = clamp(0.14 + 0.42 * bulge + 0.36 * ridge + (hash(i * 101u + 19u) - 0.5) * 0.14, -0.8, 1.0);
    } else if (rRole < 0.92) {
      // Silky inter-arm dust disk
      roleW = 2.0;
      let ang = u1 * 6.2831853;
      let r = 0.06 + pow(max(u2, 1e-6), 0.65) * maxR * 1.06;
      let p = vec2f(cos(ang), sin(ang)) * r;
      dstPos = rot2(vec2f(p.x, p.y * diskTilt), diskRoll);
      dstDepth = clamp(0.08 + 0.35 * exp(-(r * r) / (0.26 * 0.26)) + (u3 - 0.5) * 0.32, -0.9, 0.95);
    } else {
      // Detached outer bokeh star field
      roleW = 3.0;
      let ang = u1 * 6.2831853;
      let r = maxR * (0.78 + pow(max(u2, 1e-6), 1.4) * 0.55);
      let p = vec2f(cos(ang), sin(ang)) * r;
      dstPos = rot2(vec2f(p.x, p.y * diskTilt), diskRoll);
      dstDepth = (u3 - 0.5) * 1.75;
    }
  } else if (shapeId == 3) {
    // Shape 3: Polar Rose r = R0 * cos(k * theta), k in 3..7, sculpted petal ridges + contour filaments.
    let kPetals = clamp(round(shapeParam), 3.0, 7.0);
    let roseR = clamp(cfg.physics.y * 1.32, 0.30, 0.44);

    if (rRole < 0.56) {
      // Sculpted volumetric petal body with central vein ridge
      roleW = 0.0;
      let theta = u1 * 6.2831853;
      let cVal = cos(kPetals * theta);
      let radFrac = pow(max(u2, 1e-6), 0.56);
      let r = roseR * cVal * radFrac;
      dstPos = vec2f(cos(theta), sin(theta)) * r;
      let vein = pow(max(abs(cVal), 1e-5), 1.35);
      dstDepth = clamp(0.16 + 0.76 * vein * (1.0 - 0.32 * radFrac) + (u3 - 0.5) * 0.12, -0.8, 1.0);
    } else if (rRole < 0.85) {
      // Razor-crisp petal contour filaments
      roleW = 1.0;
      let theta = u1 * 6.2831853;
      let cVal = cos(kPetals * theta);
      let radFrac = 0.90 + 0.11 * u2;
      let r = roseR * cVal * radFrac;
      dstPos = vec2f(cos(theta), sin(theta)) * r;
      dstDepth = clamp(0.42 + 0.42 * abs(cVal) + (u3 - 0.5) * 0.14, -0.8, 1.0);
    } else if (rRole < 0.93) {
      // Delicate corolla center & inner filaments
      roleW = 2.0;
      let theta = u1 * 6.2831853;
      let r = 0.032 + 0.068 * sqrt(u2);
      dstPos = vec2f(cos(theta), sin(theta)) * r;
      dstDepth = clamp(0.55 + 0.35 * (1.0 - sqrt(u2)) + (u3 - 0.5) * 0.16, -0.8, 1.0);
    } else {
      // Floating bokeh pollen sparks
      roleW = 3.0;
      let theta = u1 * 6.2831853;
      let r = roseR * (0.72 + pow(max(u2, 1e-6), 1.4) * 0.52);
      dstPos = vec2f(cos(theta), sin(theta)) * r;
      dstDepth = (u3 - 0.5) * 1.75;
    }
  } else if (shapeId == 7) {
    // Shape 7: True 3D Volumetric Trefoil Torus Knot (p=2, q=3..5) with genuine 3D overpasses & underpasses!
    let pKnot = 2.0;
    let qKnot = clamp(round(shapeParam), 3.0, 5.0);
    let rMaj = clamp(cfg.physics.y * 0.92, 0.21, 0.30);
    let rAmp = rMaj * 0.44;
    let rTube = rMaj * 0.26;
    if (rRole < 0.72) {
      roleW = 0.0;
      let uAng = u1 * 6.2831853;
      let vAng = u2 * 6.2831853;
      let radK = rMaj + rAmp * cos(qKnot * uAng);
      let cPos = vec3f(radK * cos(pKnot * uAng), radK * sin(pKnot * uAng), rAmp * 1.35 * sin(qKnot * uAng));
      let uN = uAng + 0.002;
      let radN = rMaj + rAmp * cos(qKnot * uN);
      let cNext = vec3f(radN * cos(pKnot * uN), radN * sin(pKnot * uN), rAmp * 1.35 * sin(qKnot * uN));
      let tang = normalize(cNext - cPos);
      let refUp = select(vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0), abs(tang.z) > 0.92);
      let nrm = normalize(cross(tang, refUp));
      let binrm = cross(tang, nrm);
      let shellR = rTube * (0.42 + 0.58 * sqrt(u3));
      let pt = cPos + (nrm * cos(vAng) + binrm * sin(vAng)) * shellR;
      dstPos = pt.xy;
      dstDepth = clamp(pt.z / max(rAmp * 1.45 + rTube, 0.05) + (u4 - 0.5) * 0.08, -0.98, 0.98);
    } else if (rRole < 0.91) {
      roleW = 1.0;
      let uAng = u1 * 6.2831853;
      let strand = floor(u2 * 3.0) * 2.0943951;
      let vAng = uAng * 5.0 + strand + (u3 - 0.5) * 0.18;
      let radK = rMaj + rAmp * cos(qKnot * uAng);
      let cPos = vec3f(radK * cos(pKnot * uAng), radK * sin(pKnot * uAng), rAmp * 1.35 * sin(qKnot * uAng));
      let uN = uAng + 0.002;
      let radN = rMaj + rAmp * cos(qKnot * uN);
      let cNext = vec3f(radN * cos(pKnot * uN), radN * sin(pKnot * uN), rAmp * 1.35 * sin(qKnot * uN));
      let tang = normalize(cNext - cPos);
      let refUp = select(vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0), abs(tang.z) > 0.92);
      let nrm = normalize(cross(tang, refUp));
      let binrm = cross(tang, nrm);
      let shellR = rTube * (0.94 + 0.08 * u4);
      let pt = cPos + (nrm * cos(vAng) + binrm * sin(vAng)) * shellR;
      dstPos = pt.xy;
      dstDepth = clamp(pt.z / max(rAmp * 1.45 + rTube, 0.05), -0.98, 0.98);
    } else {
      roleW = 3.0;
      let ang = u1 * 6.2831853;
      let rad = rMaj + rAmp + 0.04 + pow(max(u2, 1e-6), 1.4) * 0.24;
      dstPos = vec2f(cos(ang), sin(ang)) * rad;
      dstDepth = (u3 - 0.5) * 1.85;
    }
  } else {
    // Shape 0 (default): Exact 4-point concave Star + organic Halo Ring (100% faithful to original).
    let pExp = 1.0 / 0.56;
    var unitHome = vec2f(0.0);

    if (rRole < 0.38) {
      roleW = 0.0;
      let sx = select(-1.0, 1.0, u3 > 0.5);
      let sy = select(-1.0, 1.0, u4 > 0.5);
      let rad = pow(u1, 0.50);
      let split = u2;
      let ax = rad * pow(split, pExp);
      let ay = rad * pow(1.0 - split, pExp);
      unitHome = vec2f(sx * ax, sy * ay);
      dstDepth = 0.20 + 0.72 * starRelief(unitHome, 1.0) + (hash(i * 97u + 7u) - 0.5) * 0.12;
    } else if (rRole < 0.52) {
      roleW = 1.0;
      let sx = select(-1.0, 1.0, u3 > 0.5);
      let sy = select(-1.0, 1.0, u4 > 0.5);
      let rad = 0.85 + 0.16 * u1;
      let split = u2;
      unitHome = vec2f(sx * rad * pow(split, pExp), sy * rad * pow(1.0 - split, pExp));
      dstDepth = 0.36 + (hash(i * 101u + 19u) - 0.5) * 0.16;
    } else if (rRole < 0.94) {
      roleW = 2.0;
      let rawAng = u1 * 6.2831853;
      let ang = rawAng + 0.16 * sin(3.0 * rawAng + 0.6) + 0.09 * cos(5.0 * rawAng - 0.4);
      let gauss = (u2 + u3 + u4 - 1.5) * 0.72;
      let tubeHalf = 0.145 + 0.055 * sin(2.0 * ang + 1.1) + 0.03 * cos(4.0 * ang);
      let r = 1.0 + gauss * tubeHalf;
      unitHome = vec2f(cos(ang), sin(ang)) * r;
      dstDepth = 0.24 + 0.56 * cos(clamp(gauss * 1.45, -1.5, 1.5)) + (hash(i * 109u + 29u) - 0.5) * 0.24;
    } else {
      roleW = 3.0;
      let ang = u1 * 6.2831853;
      let r = 1.05 + pow(u2, 1.65) * 0.34;
      unitHome = vec2f(cos(ang), sin(ang)) * r;
      dstDepth = (u3 - 0.5) * 1.75;
    }

    let scaleR = select(cfg.physics.y, cfg.physics.x, roleW < 1.5);
    dstPos = unitHome * scaleR;
  }

  goalRW[i] = GoalSample(dstPos, dstDepth, roleW);
}

// Shared separable 2D CDF binary-search helper (exact piecewise-linear sub-pixel sampling).
fn sampleSeparableCdf(i: u32, gridW: u32, gridH: u32) -> GoalSample {
  let uPair = r2Coord(i);
  let uRow = uPair.x;
  let uCol = uPair.y;

  // Binary search marginal rowCdf[0..gridH-1]
  var loY = 0u;
  var hiY = gridH - 1u;
  for (var sY = 0u; sY < 9u; sY++) {
    if (loY >= hiY) { break; }
    let mid = (loY + hiY) >> 1u;
    if (cdfRowRO[mid] < uRow) {
      loY = mid + 1u;
    } else {
      hiY = mid;
    }
  }
  let rowIdx = loY;
  var prevRow = 0.0;
  if (rowIdx > 0u) { prevRow = cdfRowRO[rowIdx - 1u]; }
  let curRow = cdfRowRO[rowIdx];
  let fracY = clamp((uRow - prevRow) / max(curRow - prevRow, 1e-6), 0.0, 1.0);

  // Binary search conditional colCdf[rowIdx * gridW .. rowIdx * gridW + gridW - 1]
  let rowBase = rowIdx * gridW;
  var loX = 0u;
  var hiX = gridW - 1u;
  for (var sX = 0u; sX < 10u; sX++) {
    if (loX >= hiX) { break; }
    let mid = (loX + hiX) >> 1u;
    if (cdfColRO[rowBase + mid] < uCol) {
      loX = mid + 1u;
    } else {
      hiX = mid;
    }
  }
  let colIdx = loX;
  var prevCol = 0.0;
  if (colIdx > 0u) { prevCol = cdfColRO[rowBase + colIdx - 1u]; }
  let curCol = cdfColRO[rowBase + colIdx];
  let fracX = clamp((uCol - prevCol) / max(curCol - prevCol, 1e-6), 0.0, 1.0);

  let uv = vec2f(
    (f32(colIdx) + fracX) / f32(gridW),
    (f32(rowIdx) + fracY) / f32(gridH)
  );
  let basePhys = toPhys(uv);

  // Bilinear relief lookup for smooth 2.5D velvet domes.
  let x1 = min(colIdx + 1u, gridW - 1u);
  let y1 = min(rowIdx + 1u, gridH - 1u);
  let r00 = cdfReliefRO[rowIdx * gridW + colIdx];
  let r10 = cdfReliefRO[rowIdx * gridW + x1];
  let r01 = cdfReliefRO[y1 * gridW + colIdx];
  let r11 = cdfReliefRO[y1 * gridW + x1];
  let relief = mix(mix(r00, r10, fracX), mix(r01, r11, fracX), fracY);

  // 92% sculpted foreground (role 0 core dome / role 1 crisp edge bevel), 8% macro bokeh dust (role 3).
  let rRole = hash(i * 17u + 3u);
  if (rRole < 0.92) {
    let roleW = select(0.0, 1.0, relief < 0.38);
    let depthVal = clamp(0.14 + 0.78 * relief + (hash(i * 97u + 7u) - 0.5) * 0.08, -0.5, 1.0);
    return GoalSample(basePhys, depthVal, roleW);
  }
  let dustAng = hash(i * 31u + 11u) * 6.2831853;
  let dustRad = 0.045 + pow(max(hash(i * 47u + 23u), 1e-6), 1.45) * 0.24;
  let dustPos = fold(basePhys + vec2f(cos(dustAng), sin(dustAng)) * dustRad);
  let dustDepth = (hash(i * 61u + 37u) - 0.5) * 1.75;
  return GoalSample(dustPos, dustDepth, 3.0);
}

// CPU-built 320x200 CDF sampler for Live Text (shape 4) & SVG/PNG Logo (shape 5).
@compute @workgroup_size(128)
fn sampleCdfGoals(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(cfg.time.z)) { return; }
  goalRW[i] = sampleSeparableCdf(i, 320u, 200u);
}

// 100% GPU Webcam Silhouette CDF — Pass 1: luminance + Sobel edges + EMA temporal smoothing (160x100).
fn sampleCamLuma(uv: vec2f) -> f32 {
  let c = textureSampleLevel(tex0, linSampler, clamp(uv, vec2f(0.0), vec2f(1.0)), 0).rgb;
  return dot(c, vec3f(0.299, 0.587, 0.114));
}

@compute @workgroup_size(8, 8)
fn webcamPdf(@builtin(global_invocation_id) id: vec3u) {
  let dims = vec2u(160u, 100u);
  if (any(id.xy >= dims)) { return; }

  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let h = 1.0 / vec2f(dims);

  let l00 = sampleCamLuma(uv + vec2f(-h.x, -h.y));
  let l01 = sampleCamLuma(uv + vec2f(0.0, -h.y));
  let l02 = sampleCamLuma(uv + vec2f(h.x, -h.y));
  let l10 = sampleCamLuma(uv + vec2f(-h.x, 0.0));
  let l11 = sampleCamLuma(uv);
  let l12 = sampleCamLuma(uv + vec2f(h.x, 0.0));
  let l20 = sampleCamLuma(uv + vec2f(-h.x, h.y));
  let l21 = sampleCamLuma(uv + vec2f(0.0, h.y));
  let l22 = sampleCamLuma(uv + vec2f(h.x, h.y));

  let gx = (l02 + 2.0 * l12 + l22) - (l00 + 2.0 * l10 + l20);
  let gy = (l20 + 2.0 * l21 + l22) - (l00 + 2.0 * l01 + l02);
  let grad = sqrt(gx * gx + gy * gy);

  let thresh = clamp(cfg.shapeOpt.z, 0.02, 0.95);
  let edgeWeight = max(0.0, cfg.grid.w);
  let bodyW = smoothstep(thresh * 0.65, min(1.0, thresh + 0.32), l11);
  let edgeW = clamp(grad * 1.45 * edgeWeight, 0.0, 1.65);

  // Soft vignette down-weights noisy webcam corners slightly while keeping full subject presence.
  let edgeMargin = smoothstep(0.0, 0.05, uv.x) * smoothstep(0.0, 0.05, 1.0 - uv.x)
                 * smoothstep(0.0, 0.05, uv.y) * smoothstep(0.0, 0.05, 1.0 - uv.y);
  let rawW = max((bodyW * 0.82 + edgeW * 0.95) * (0.25 + 0.75 * edgeMargin), 0.002);
  let rawRelief = clamp(0.16 + 0.56 * bodyW + 0.36 * min(grad * 1.2, 1.0), 0.0, 1.0);

  let prevEma = textureLoad(tex1, vec2i(id.xy), 0).xy;
  let emaAlpha = select(0.25, 1.0, prevEma.x <= 1e-5);
  let emaW = mix(prevEma.x, rawW, emaAlpha);
  let emaRelief = mix(prevEma.y, rawRelief, emaAlpha);

  textureStore(outTex, id.xy, vec4f(emaW, emaRelief, grad, 1.0));
  let idx = id.y * 160u + id.x;
  camPdfRW[idx] = emaW;
  camReliefRW[idx] = emaRelief;
}

// 100% GPU Webcam Silhouette CDF — Pass 2: Hillis-Steele workgroup prefix scan per row (100 workgroups of 256).
@compute @workgroup_size(256)
fn scanRowsCdf(
  @builtin(workgroup_id) wgId: vec3u,
  @builtin(local_invocation_id) locId: vec3u
) {
  let row = wgId.x;
  if (row >= 100u) { return; }
  let col = locId.x;
  let base = row * 160u;

  var initVal = 0.0;
  if (col < 160u) {
    initVal = max(cdfColRO[base + col], 0.0);
  }
  rowScanA[col] = initVal;
  workgroupBarrier();

  for (var stepIdx = 0u; stepIdx < 8u; stepIdx++) {
    let offset = 1u << stepIdx;
    if ((stepIdx & 1u) == 0u) {
      var val = rowScanA[col];
      if (col >= offset) { val += rowScanA[col - offset]; }
      rowScanB[col] = val;
    } else {
      var val = rowScanB[col];
      if (col >= offset) { val += rowScanB[col - offset]; }
      rowScanA[col] = val;
    }
    workgroupBarrier();
  }

  let rowTotal = rowScanA[159u];
  if (col == 0u) {
    camRowSumsRW[row] = rowTotal;
  }
  if (col < 160u) {
    let normVal = select(f32(col + 1u) / 160.0, rowScanA[col] / rowTotal, rowTotal > 1e-8);
    camPdfRW[base + col] = select(normVal, 1.0, col == 159u);
  }
}

// 100% GPU Webcam Silhouette CDF — Pass 3: Hillis-Steele marginal prefix scan over 100 row sums (1 workgroup of 128).
@compute @workgroup_size(128)
fn scanMarginalCdf(@builtin(local_invocation_id) locId: vec3u) {
  let row = locId.x;
  var initVal = 0.0;
  if (row < 100u) {
    initVal = max(cdfRowRO[row], 0.0);
  }
  margScanA[row] = initVal;
  workgroupBarrier();

  for (var stepIdx = 0u; stepIdx < 7u; stepIdx++) {
    let offset = 1u << stepIdx;
    if ((stepIdx & 1u) == 0u) {
      var val = margScanA[row];
      if (row >= offset) { val += margScanA[row - offset]; }
      margScanB[row] = val;
    } else {
      var val = margScanB[row];
      if (row >= offset) { val += margScanB[row - offset]; }
      margScanA[row] = val;
    }
    workgroupBarrier();
  }

  let totalMass = margScanB[99u];
  if (row < 100u) {
    let normVal = select(f32(row + 1u) / 100.0, margScanB[row] / totalMass, totalMass > 1e-8);
    camRowSumsRW[row] = select(normVal, 1.0, row == 99u);
  }
}

// 100% GPU Webcam Silhouette CDF — Pass 4: binary search 160x100 CDF into goalBuf[i].
@compute @workgroup_size(128)
fn sampleCamCdfGoals(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(cfg.time.z)) { return; }
  goalRW[i] = sampleSeparableCdf(i, 160u, 100u);
}

// Animate a resting goal point according to shapeId dynamics (Star breathing/halo orbit, Torus precession,
// Galaxy Keplerian differential orbit, Rose hypnotic bloom, Text/Logo velvet breath, Webcam live silhouette).
fn animateGoalPos(basePos: vec2f, roleVal: f32, shapeId: i32, i: u32, t: f32, phase: f32) -> vec2f {
  if (shapeId == 0) {
    if (roleVal < 1.5) {
      let breathe = 1.0 + 0.028 * sin(t * 0.85 + phase * 0.15);
      let ang = 0.03 * sin(t * 0.35);
      return rot2(basePos, ang) * breathe;
    }
    let orbitSpeed = select(0.11, 0.19, roleVal > 2.5);
    let ang = t * orbitSpeed * (0.75 + 0.5 * hash(i * 73u + 13u));
    let rot = rot2(basePos, ang);
    let baseAng = atan2(rot.y, rot.x);
    let waveShift = haloWave(baseAng, t);
    let rDir = rot / max(length(rot), 1e-4);
    return rot + rDir * waveShift;
  }
  if (shapeId == 1) {
    // Tilted Torus gentle precession & radial breath
    let rock = 0.065 * sin(t * 0.42);
    let breathe = 1.0 + 0.024 * sin(t * 0.72 + phase * 0.25);
    let p = rot2(basePos, rock) * breathe;
    if (roleVal > 2.5) {
      return rot2(p, t * 0.12 * (0.7 + 0.6 * hash(i * 73u + 13u)));
    }
    return p;
  }
  if (shapeId == 2) {
    // Galaxy Keplerian differential orbit inside the inclined disk plane
    let diskTilt = 0.78;
    let diskRoll = -0.24;
    let unrolled = rot2(basePos, -diskRoll);
    let diskP = vec2f(unrolled.x, unrolled.y / diskTilt);
    let rDisk = length(diskP);
    let omega = 0.24 / (0.14 + rDisk * 1.65);
    let orbited = rot2(diskP, t * omega);
    return rot2(vec2f(orbited.x, orbited.y * diskTilt), diskRoll);
  }
  if (shapeId == 3) {
    // Polar Rose slow bloom rotation & petal wave
    let ang = t * select(0.085, 0.15, roleVal > 2.5);
    let wave = 1.0 + 0.028 * sin(t * 0.92 - length(basePos) * 5.0 + phase * 0.12);
    return rot2(basePos, ang) * wave;
  }
  if (shapeId == 4 || shapeId == 5) {
    // Text & Logo: crisp upright velvet breath so typography & emblems stay razor-legible
    if (roleVal > 2.5) {
      let drift = vec2f(cos(t * 0.55 + phase), sin(t * 0.48 + phase)) * 0.018;
      return basePos + drift;
    }
    let breathe = 1.0 + 0.010 * sin(t * 0.85 + phase * 0.2);
    return basePos * breathe;
  }
  if (shapeId == 7 || shapeId == 8) {
    // 3D Torus Knot / Imported .OBJ slow organic rotation & breath
    let ang = t * select(0.14, 0.22, roleVal > 2.5);
    let breathe = 1.0 + 0.022 * sin(t * 0.78 + phase * 0.2);
    return rot2(basePos, ang) * breathe;
  }
  // Shape 6 (Webcam): tight live silhouette tracking + subtle shimmer for outer bokeh dust
  if (roleVal > 2.5) {
    return basePos + vec2f(cos(t * 0.7 + phase), sin(t * 0.62 + phase)) * 0.016;
  }
  return basePos;
}

@compute @workgroup_size(128)
fn advanceSwarm(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let count = u32(cfg.time.z);
  if (i >= count) { return; }

  let dt = cfg.time.x;
  let t = cfg.time.y;
  let shapeId = i32(cfg.morph.x + 0.5);
  let morphProg = cfg.morph.y;
  let gs = goalRO[i];

  if (cfg.time.w > 0.5 && cfg.time.w < 1.5) {
    let uv = clamp(toUv(fold(gs.dstPos)), vec2f(0.002), vec2f(0.998));
    grainsRW[i] = Grain(uv, vec2f(0.0), gs.dstPos, gs.roleWeight, gs.dstDepth);
    return;
  }
  if (dt <= 0.0) { return; }

  var g = grainsRW[i];
  let q = toPhys(g.pos);

  // If a new morph interrupts a previous morph mid-flight, anchor g.home at current physical position.
  if (cfg.time.w > 1.5) {
    g.home = q;
  }

  let uFluid = sampleFluid(g.pos);
  let fPhys = uFluid * vec2f(1.6, 1.0);
  let fSpeed = length(fPhys);

  let starR = cfg.physics.x;
  let haloR = cfg.physics.y;
  let elast = cfg.physics.z;
  let coupling = cfg.physics.w;
  let phase = hash(i * 131u + 5u) * 6.2831853;

  // Compute animated destination for current shape, then apply staggered organic morphing if in transit.
  let animDst = animateGoalPos(gs.dstPos, gs.roleWeight, shapeId, i, t, phase);
  var goal = animDst;
  var curRole = gs.roleWeight;
  var morphArcEnv = 0.0;
  var arcSign = 1.0;

  if (morphProg < 0.999) {
    let delayI = 0.35 * hash(i * 193u + 7u);
    let mixI = smoothstep(delayI, delayI + 0.65, morphProg);
    let delta = animDst - g.home;
    let perpArc = vec2f(-delta.y, delta.x);
    arcSign = select(-1.0, 1.0, hash(i * 211u + 17u) > 0.5);
    morphArcEnv = sin(mixI * 3.14159265);
    let swirlArc = perpArc * (morphArcEnv * 0.28 * arcSign);
    goal = mix(g.home, animDst, mixI) + swirlArc;
    curRole = select(g.role, gs.roleWeight, mixI > 0.5);
    g.role = curRole;
  } else {
    // Commit resting home once morph settles.
    g.home = gs.dstPos;
    g.role = gs.roleWeight;
    curRole = gs.roleWeight;
  }

  // Shear-tear factor: strong fluid gusts rip grains dramatically off the sculpted shape,
  // while nonlinear spring hardening + critical damping guarantee crisp reformation even
  // under lingering vortices or continuous auto-jets.
  let tear = exp(-max(fSpeed - 0.32, 0.0) * 1.45);
  goal = fold(goal);
  let toGoal = goal - q;
  let distGoal = length(toGoal);

  var kSpring = 18.0 * elast;
  var kSwirl = 1.6;
  if (shapeId >= 4 && shapeId <= 6) {
    let isCam = shapeId == 6;
    if (curRole < 1.5) {
      kSpring = select(22.0, 26.0, isCam) * elast;
      kSwirl = select(1.1, 0.7, isCam);
    } else {
      kSpring = 6.0 * elast;
      kSwirl = 1.1;
    }
  } else {
    if (curRole == 1.0) {
      kSpring = 24.0 * elast;
      kSwirl = 1.8;
    } else if (curRole == 2.0) {
      kSpring = 17.5 * elast;
      kSwirl = 1.9;
    } else if (curRole > 2.5) {
      kSpring = 6.5 * elast;
      kSwirl = 1.1;
    }
  }
  // Progressive nonlinear hardening pulls far-torn ribbons firmly back to their sculpted silhouette.
  let kHard = kSpring * (1.0 + 2.4 * distGoal);
  // Critical damping (2 * sqrt(kHard)) guarantees snappy reformation with zero runaway orbiting!
  let drag = 1.95 * sqrt(max(kHard, 1.0));

  // Slightly boost spring responsiveness during morphing so staggered flight follows the swirlArc cleanly.
  var kEff = kHard;
  if (morphArcEnv > 0.01) {
    kEff *= 1.0 + 0.65 * morphArcEnv * clamp(cfg.morph.z, 0.4, 2.5);
  }

  // Tangential spiral-in so detached ribbons fold gracefully back instead of snapping straight.
  let tangent = vec2f(-toGoal.y, toGoal.x);
  let pull = (toGoal * kEff + tangent * (kSwirl * min(distGoal * 2.5, 1.0))) * (0.45 + 0.55 * tear);

  // Subtle ambient curl turbulence for silky fibrous life.
  var turbAmp = select(0.055, 0.022, curRole < 1.5);
  if (shapeId >= 4 && shapeId <= 6 && curRole < 1.5) {
    turbAmp = 0.012;
  }
  let turb = microTurbulence(q, t) * turbAmp;

  // Star interior radial repulsion for halo grains (shape 0 settled only) so the obsidian gap stays crisp.
  var gapForce = vec2f(0.0);
  if (shapeId == 0 && morphProg >= 0.999 && curRole >= 1.5) {
    let m = starMetric(q, starR * 1.18);
    if (m < 1.0 && fSpeed < 0.30) {
      let outDir = q / max(length(q), 1e-4);
      gapForce = outDir * (1.0 - m) * 2.6 * tear;
    }
  }

  // Quadratic-saturating fluid gust push: violent brush swipes tear ribbons dramatically,
  // while weak residual vortices or ambient jets only impart a delicate silky breath.
  var vPhys = g.vel * vec2f(1.6, 1.0);
  let fDir = fPhys / max(fSpeed, 1e-4);
  let gust = (fSpeed * fSpeed) / (0.20 + fSpeed * 0.90);
  let fluidPush = fDir * (gust * 4.8 * coupling);
  vPhys += (pull + turb + gapForce + fluidPush) * dt;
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
  var goalZ = 0.0;
  if (shapeId == 0) {
    if (curRole < 1.5) {
      goalZ = 0.16 + 0.64 * starRelief(nextQ, starR) - min(distGoal * 1.6, 0.65);
    } else if (curRole < 2.5) {
      let radOff = (length(nextQ) - haloR) / 0.11;
      goalZ = 0.38 * cos(clamp(radOff * 1.35, -1.5, 1.5)) + 0.28 * sin(phase + t * 0.7) - min(spd * 0.45, 0.55);
    } else {
      goalZ = 0.75 * sin(phase + t * 0.9) + clamp(spd * 0.5 - 0.2, -0.5, 0.6);
    }
  } else if (curRole < 2.5) {
    goalZ = gs.dstDepth - min(distGoal * 1.35, 0.55) + 0.05 * sin(phase + t * 0.75) + morphArcEnv * 0.22 * arcSign;
  } else {
    goalZ = 0.75 * sin(phase + t * 0.9) + clamp(spd * 0.5 - 0.2, -0.5, 0.6);
  }
  g.depth = mix(g.depth, clamp(goalZ, -1.0, 1.0), min(1.0, dt * 4.5));

  grainsRW[i] = g;
}

// Clear atomic density splat buffer.
@compute @workgroup_size(256)
fn clearSplat(@builtin(global_invocation_id) id: vec3u) {
  let total = u32(cfg.grid.x) * u32(cfg.grid.y) * 4u;
  if (id.x >= total) { return; }
  atomicStore(&splatAtomic[id.x], 0u);
}

// Atomic 2D splat of all grains into 320x200 density + height + foreground + speed grid.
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
  for (var dy = -1; dy <= 1; dy++) {
    let wy = select(1.0, 2.0, dy == 0);
    for (var dx = -1; dx <= 1; dx++) {
      let wx = select(1.0, 2.0, dx == 0);
      acc += loadSplat(p + vec2i(dx, dy), w, h) * (wx * wy);
    }
  }
  acc /= 16.0;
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

// Volumetric Beer-Lambert self-shadowing + multi-scale AO + warm single scattering + 2.5D relief normal.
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

  let hL = textureSampleLevel(tex0, linSampler, uv - vec2f(texel.x * 2.0, 0.0), 0);
  let hR = textureSampleLevel(tex0, linSampler, uv + vec2f(texel.x * 2.0, 0.0), 0);
  let hT = textureSampleLevel(tex0, linSampler, uv - vec2f(0.0, texel.y * 2.0), 0);
  let hB = textureSampleLevel(tex0, linSampler, uv + vec2f(0.0, texel.y * 2.0), 0);
  let grad = vec2f(
    (hR.x - hL.x) * 0.45 + (hR.y - hL.y) * 1.6,
    (hB.x - hT.x) * 0.45 + (hB.y - hT.y) * 1.6
  );
  let normal = normalize(vec3f(-grad * 4.4, 1.0));

  let lightUv = cfg.optics.xy;
  let toLightUv = lightUv - uv;
  let lightDist = max(length(toLightUv * vec2f(1.6, 1.0)), 0.08);
  let lightDir2D = normalize(toLightUv * vec2f(1.6, 1.0));
  let lightDir3D = normalize(vec3f(lightDir2D * 0.72, 0.69));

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
    let rayZ = currZ + dist * 0.62;
    let heightGate = 0.24 + 0.76 * smoothstep(-0.22, 0.14, samp.y - rayZ);
    let stepWeight = 0.075 + 0.14 * u;
    tau += min(samp.x, 1.35) * heightGate * stepWeight * cfg.optics.z;
  }
  let shadowTrans = clamp(exp(-tau * 1.32), 0.06, 1.0);

  let multiRho = d0.x * 0.22 + d1.x * 0.34 + d2.x * 0.26 + d3.x * 0.18;
  let ao = clamp(exp(-multiRho * 0.62 * cfg.optics.z), 0.20, 1.0);

  let powder = 1.0 - exp(-d0.x * 2.6);
  let scatter = shadowTrans * (0.28 + 0.72 * powder) * exp(-tau * 0.35) + exp(-tau * 0.52) * 0.34 * (1.0 - ao);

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
  @location(0) local: vec2f,
  @location(1) halfSpan: f32,
  @location(2) color: vec4f,
  @location(3) softness: f32,
}

// Analytic swept-disc motion blur + macro depth-of-field bokeh + optional logo RGBA tint.
@vertex
fn spriteSwarm(@builtin(vertex_index) vIdx: u32, @builtin(instance_index) i: u32) -> VSOut {
  let g = grainsRO[i];
  let corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  let corner = corners[vIdx];

  let aspect = cfg.view.x / max(cfg.view.y, 1.0);
  // Fit-to-height on ultrawide (>16:10) so Star/Halo/Torus/Galaxy/Text never crop top & bottom!
  let scale = select(vec2f(aspect / 1.6, 1.0), vec2f(aspect / 1.6, 1.0) * (1.6 / aspect), aspect < 1.6);

  let clampedPos = clamp(g.pos, vec2f(0.0), vec2f(1.0));
  let lit = textureSampleLevel(tex0, linSampler, clampedPos, 0);
  let dens = textureSampleLevel(tex1, linSampler, clampedPos, 0);
  let direct = lit.x;
  let ao = lit.y;
  let scatter = lit.z;
  let spec = lit.w;

  let velPx = g.vel * cfg.view.xy / scale * (0.024 * cfg.view.w);
  let speedPx = length(velPx);
  let maxStretch = cfg.view.z * 9.5;
  let stretchPx = min(speedPx, maxStretch);
  let axis = select(vec2f(1.0, 0.0), velPx / max(speedPx, 1e-5), speedPx > 0.01);
  let perp = vec2f(-axis.y, axis.x);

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

  let hGrain = hash(i * 59u + 7u);
  let phaseBase = cfg.style.y;
  var shadowCol = spectrum(phaseBase + 0.03 + 0.05 * hGrain) * 0.34;
  var bodyCol = spectrum(phaseBase + 0.20 + 0.14 * hGrain + 0.04 * select(0.0, 1.0, g.role >= 1.5));
  var scatterCol = spectrum(phaseBase + 0.44 + 0.12 * hGrain);
  var hiCol = mix(spectrum(phaseBase + 0.68), vec3f(1.0, 0.88, 0.84), 0.35);

  // Sample logo RGBA tint texture (tex2) when active, mixing in linear space before volumetric lighting
  // so real 2.5D self-shadowing, AO, scatter, and highlights remain completely intact.
  let tintUv = clamp(select(toUv(g.home), clampedPos, cfg.morph.y < 0.99), vec2f(0.002), vec2f(0.998));
  let logoSamp = textureSampleLevel(tex2, linSampler, tintUv, 0);
  if (cfg.shapeOpt.y > 0.5 && cfg.shapeOpt.w > 0.001 && !isOuter) {
    let logoLin = pow(max(logoSamp.rgb, vec3f(1e-6)), vec3f(2.2));
    let mixW = clamp(cfg.shapeOpt.w, 0.0, 1.0) * smoothstep(0.04, 0.32, logoSamp.a);
    bodyCol = mix(bodyCol, logoLin, mixW);
    shadowCol = mix(shadowCol, logoLin * 0.24, mixW);
    scatterCol = mix(scatterCol, mix(logoLin * 1.15, vec3f(1.0), 0.16), mixW * 0.85);
    hiCol = mix(hiCol, mix(logoLin, vec3f(1.0), 0.65), mixW * 0.60);
  }

  let velNorm = smoothstep(0.06, 0.85, length(g.vel * vec2f(1.6, 1.0)));
  var col = shadowCol * (0.42 + 0.58 * ao);
  col += bodyCol * (0.24 * ao + 0.92 * direct * (0.38 + 0.62 * ao));
  col += scatterCol * (0.52 * scatter * (0.38 + 0.62 * velNorm));
  col += hiCol * (0.58 * spec + 0.32 * velNorm * direct);

  let shapeId = i32(cfg.morph.x + 0.5);
  if (g.role < 1.5) {
    var relief = clamp(g.depth, 0.0, 1.0);
    if (shapeId == 0) {
      let q = toPhys(g.pos);
      relief = starRelief(q, cfg.physics.x);
    }
    col = col * (0.85 + 0.45 * relief) + bodyCol * (0.28 * relief * direct) + hiCol * (0.24 * relief * relief * (0.35 + 0.65 * direct));
  } else if (isOuter) {
    col = mix(col, scatterCol * 1.15 + hiCol * 0.25, 0.45 + 0.35 * velNorm);
  }

  let lum = dot(col, vec3f(0.24, 0.57, 0.19));
  col = max(mix(vec3f(lum), col, cfg.style.z) * cfg.style.w, vec3f(0.0));

  let dofAtten = 1.0 / (1.0 + coc * coc * 1.15);
  let stretchAtten = 1.0 / (1.0 + halfSpan * 0.48);
  let densBoost = mix(0.88, 1.12, smoothstep(0.0, 1.2, dens.x));
  let roleAlpha = select(1.0, 0.55, isOuter);
  let alpha = clamp(cfg.style.x * roleAlpha * dofAtten * stretchAtten * densBoost * (0.72 + 0.28 * hGrain), 0.015, 0.92);

  let softness = clamp(0.30 + coc * 0.32, 0.26, 0.90);
  let local = vec2f(corner.x * (halfSpan + 1.0), corner.y);
  return VSOut(vec4f(ndc, 0.0, 1.0), local, halfSpan, vec4f(col, alpha), softness);
}

// ============================================================================
// OPTIONAL VOLUME 2.5D KERNELS: 16-BIN GPU Z-SORT & 4-SLICE DEEP SHADOWING
// Dispatched ONLY when config.volume25d is enabled (0 ms when OFF).
// ============================================================================
@compute @workgroup_size(16)
fn clearDepthBins(@builtin(local_invocation_id) locId: vec3u) {
  let b = locId.x;
  if (b < 16u) {
    atomicStore(&binHistRW[b], 0u);
  }
}

@compute @workgroup_size(128)
fn countDepthBins(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(cfg.time.z)) { return; }
  let g = grainsRO[i];
  let proj = project3d(toPhys(g.pos), g.depth);
  let bin = depthBinOf(proj.z);
  atomicAdd(&binHistRW[bin], 1u);
}

@compute @workgroup_size(16)
fn prefixSumBins(@builtin(local_invocation_id) locId: vec3u) {
  let b = locId.x;
  if (b >= 16u) { return; }
  var sum = 0u;
  for (var k = 0u; k < b; k++) {
    sum += atomicLoad(&binHistRW[k]);
  }
  atomicStore(&binOffRW[b], sum);
}

@compute @workgroup_size(128)
fn scatterSortedIdx(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(cfg.time.z)) { return; }
  let g = grainsRO[i];
  let proj = project3d(toPhys(g.pos), g.depth);
  let bin = depthBinOf(proj.z);
  let slot = atomicAdd(&binOffRW[bin], 1u);
  if (slot < u32(cfg.time.z)) {
    sortedIdxRW[slot] = i;
  }
}

@compute @workgroup_size(128)
fn splatSlices(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(cfg.time.z)) { return; }
  let g = grainsRO[i];
  let proj = project3d(toPhys(g.pos), g.depth);
  let pUv = toUv(proj.xy);
  if (any(pUv < vec2f(0.0)) || any(pUv > vec2f(1.0))) { return; }
  let w = i32(cfg.grid.x);
  let h = i32(cfg.grid.y);
  let p = clamp(vec2i(pUv * vec2f(f32(w), f32(h))), vec2i(0), vec2i(w - 1, h - 1));
  let base = u32((p.y * w + p.x) * 4);
  let zNorm = clamp((proj.z + 0.45) / 0.90, 0.0, 0.9999);
  let slice = min(3u, u32(zNorm * 4.0));
  let wDens = select(48u, 72u, g.role < 1.5);
  atomicAdd(&splatAtomic[base + slice], wDens);
}

@compute @workgroup_size(8, 8)
fn resolveSlices(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(outTex);
  if (any(id.xy >= dims)) { return; }
  let p = vec2i(id.xy);
  let w = i32(dims.x);
  let h = i32(dims.y);
  var acc = vec4f(0.0);
  for (var dy = -1; dy <= 1; dy++) {
    let wy = select(1.0, 2.0, dy == 0);
    for (var dx = -1; dx <= 1; dx++) {
      let wx = select(1.0, 2.0, dx == 0);
      acc += loadSplat(p + vec2i(dx, dy), w, h) * (wx * wy);
    }
  }
  acc /= 16.0;
  let countScale = 262144.0 / max(cfg.time.z, 32000.0);
  let sDens = clamp(log2(vec4f(1.0) + acc * (countScale / 720.0)) * 0.65, vec4f(0.0), vec4f(2.0));
  textureStore(outTex, id.xy, sDens);
}

@vertex
fn spriteSwarmVol(@builtin(vertex_index) vIdx: u32, @builtin(instance_index) instIdx: u32) -> VSOut {
  let i = sortedIdxRO[instIdx];
  let g = grainsRO[i];
  let corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  let corner = corners[vIdx];

  let aspect = cfg.view.x / max(cfg.view.y, 1.0);
  let scale = select(vec2f(aspect / 1.6, 1.0), vec2f(aspect / 1.6, 1.0) * (1.6 / aspect), aspect < 1.6);

  let proj = project3d(toPhys(g.pos), g.depth);
  let projUv = toUv(proj.xy);
  let clampedPos = clamp(g.pos, vec2f(0.0), vec2f(1.0));
  let clampedProj = clamp(projUv, vec2f(0.0), vec2f(1.0));

  let lit = textureSampleLevel(tex0, linSampler, clampedPos, 0);
  let dens = textureSampleLevel(tex1, linSampler, clampedPos, 0);
  let slices = textureSampleLevel(tex3, linSampler, clampedProj, 0);

  let zNorm = clamp((proj.z + 0.45) / 0.90, 0.0, 1.0);
  let fSlice = zNorm * 4.0;
  var fgOcc = 0.0;
  if (fSlice < 1.0) { fgOcc = slices.y + slices.z + slices.w; }
  else if (fSlice < 2.0) { fgOcc = slices.z + slices.w; }
  else if (fSlice < 3.0) { fgOcc = slices.w; }

  let sunDir2 = normalize((cfg.optics.xy - clampedProj) * vec2f(1.6, 1.0) + vec2f(1e-4, 0.0)) / vec2f(1.6, 1.0);
  let sUp1 = textureSampleLevel(tex3, linSampler, clamp(clampedProj + sunDir2 * 0.028, vec2f(0.0), vec2f(1.0)), 0);
  let sUp2 = textureSampleLevel(tex3, linSampler, clamp(clampedProj + sunDir2 * 0.064, vec2f(0.0), vec2f(1.0)), 0);
  var sunCast = 0.0;
  if (fSlice < 1.0) { sunCast = (sUp1.y + sUp1.z + sUp1.w) * 0.65 + (sUp2.z + sUp2.w) * 0.55; }
  else if (fSlice < 2.0) { sunCast = (sUp1.z + sUp1.w) * 0.7 + sUp2.w * 0.55; }
  else if (fSlice < 3.0) { sunCast = sUp1.w * 0.75 + sUp2.w * 0.45; }

  let depthShadow = exp(-(fgOcc * 0.48 + sunCast * 0.85) * cfg.optics.z * clamp(cfg.cam3d.z, 0.4, 2.0));
  let frontRim = smoothstep(0.45, 0.92, zNorm);

  let direct = lit.x * depthShadow * (0.72 + 0.45 * frontRim);
  let ao = lit.y * mix(0.58, 1.08, zNorm) * mix(0.65, 1.0, depthShadow);
  let scatter = lit.z * (0.45 + 0.65 * depthShadow);
  let spec = lit.w * depthShadow * (0.55 + 0.85 * frontRim);

  let perspScale = 1.0 / max(1.0 - proj.z * 0.42, 0.55);
  let velPx = g.vel * cfg.view.xy / scale * (0.024 * cfg.view.w) * perspScale;
  let speedPx = length(velPx);
  let maxStretch = cfg.view.z * 9.5;
  let stretchPx = min(speedPx, maxStretch);
  let axis = select(vec2f(1.0, 0.0), velPx / max(speedPx, 1e-5), speedPx > 0.01);
  let perp = vec2f(-axis.y, axis.x);

  let focusZ = 0.14;
  let isOuter = g.role > 2.5;
  let rawCoc = abs(proj.z - focusZ) * 2.4 * cfg.optics.w;
  let coc = select(min(rawCoc * 0.78, 0.72), min(rawCoc * 2.2, 2.3), isOuter);
  let grainJitter = 0.68 + 0.56 * hash(i * 43u + 19u);
  let baseRadius = cfg.view.z * grainJitter * select(0.92, 0.84, g.role < 1.5) * clamp(perspScale, 0.75, 1.35);
  let radius = min(baseRadius + coc * cfg.view.z * 1.15, select(2.8, 5.4, isOuter) * max(1.0, cfg.view.z));
  let halfSpan = (0.5 * stretchPx) / max(radius, 0.25);

  let offsetPx = axis * (corner.x * (0.5 * stretchPx + radius)) + perp * (corner.y * radius);
  let pxUv = projUv + offsetPx * scale / cfg.view.xy;
  let ndc = (pxUv - 0.5) * vec2f(2.0, -2.0) / scale;

  let hGrain = hash(i * 59u + 7u);
  let phaseBase = cfg.style.y;
  var shadowCol = spectrum(phaseBase + 0.03 + 0.05 * hGrain) * 0.28;
  var bodyCol = spectrum(phaseBase + 0.20 + 0.14 * hGrain + 0.04 * select(0.0, 1.0, g.role >= 1.5));
  var scatterCol = spectrum(phaseBase + 0.44 + 0.12 * hGrain);
  var hiCol = mix(spectrum(phaseBase + 0.68), vec3f(1.0, 0.88, 0.84), 0.38);

  let tintUv = clamp(select(toUv(g.home), clampedPos, cfg.morph.y < 0.99), vec2f(0.002), vec2f(0.998));
  let logoSamp = textureSampleLevel(tex2, linSampler, tintUv, 0);
  if (cfg.shapeOpt.y > 0.5 && cfg.shapeOpt.w > 0.001 && !isOuter) {
    let logoLin = pow(max(logoSamp.rgb, vec3f(1e-6)), vec3f(2.2));
    let mixW = clamp(cfg.shapeOpt.w, 0.0, 1.0) * smoothstep(0.04, 0.32, logoSamp.a);
    bodyCol = mix(bodyCol, logoLin, mixW);
    shadowCol = mix(shadowCol, logoLin * 0.22, mixW);
    scatterCol = mix(scatterCol, mix(logoLin * 1.15, vec3f(1.0), 0.16), mixW * 0.85);
    hiCol = mix(hiCol, mix(logoLin, vec3f(1.0), 0.65), mixW * 0.60);
  }

  let velNorm = smoothstep(0.06, 0.85, length(g.vel * vec2f(1.6, 1.0)));
  var col = shadowCol * (0.34 + 0.66 * ao);
  col += bodyCol * (0.18 * ao + 0.98 * direct * (0.32 + 0.68 * ao));
  col += scatterCol * (0.56 * scatter * (0.38 + 0.62 * velNorm));
  col += hiCol * (0.64 * spec + 0.24 * frontRim * depthShadow + 0.28 * velNorm * direct);

  let shapeId = i32(cfg.morph.x + 0.5);
  if (g.role < 1.5) {
    var relief = clamp(g.depth * 0.5 + 0.5, 0.0, 1.0);
    if (shapeId == 0) {
      let q = toPhys(g.pos);
      relief = starRelief(q, cfg.physics.x);
    }
    col = col * (0.82 + 0.48 * relief) + bodyCol * (0.28 * relief * direct) + hiCol * (0.26 * relief * relief * (0.35 + 0.65 * direct));
  } else if (isOuter) {
    col = mix(col, scatterCol * 1.15 + hiCol * 0.25, 0.45 + 0.35 * velNorm);
  }

  let lum = dot(col, vec3f(0.24, 0.57, 0.19));
  col = max(mix(vec3f(lum), col, cfg.style.z) * cfg.style.w, vec3f(0.0));

  let dofAtten = 1.0 / (1.0 + coc * coc * 1.15);
  let stretchAtten = 1.0 / (1.0 + halfSpan * 0.48);
  let densBoost = mix(0.92, 1.18, smoothstep(0.0, 1.2, dens.x));
  let roleAlpha = select(1.0, 0.55, isOuter);
  let alpha = clamp(cfg.style.x * 1.18 * roleAlpha * dofAtten * stretchAtten * densBoost * (0.76 + 0.24 * hGrain), 0.02, 0.96);

  let softness = clamp(0.28 + coc * 0.32, 0.24, 0.90);
  let local = vec2f(corner.x * (halfSpan + 1.0), corner.y);
  return VSOut(vec4f(ndc, 0.0, 1.0), local, halfSpan, vec4f(col, alpha), softness);
}

@fragment
fn paintSwarm(s: VSOut) -> @location(0) vec4f {
  let cx = clamp(s.local.x, -s.halfSpan, s.halfSpan);
  let d = length(vec2f(s.local.x - cx, s.local.y));
  let edge = 1.0 - smoothstep(1.0 - s.softness, 1.0, d);
  let a = s.color.a * edge;
  if (a < 0.002) { discard; }
  return vec4f(s.color.rgb, a);
}
`;

function resolveShapeId(rawShape) {
  if (typeof rawShape === "number" && Number.isFinite(rawShape)) {
    return Math.max(0, Math.min(8, Math.round(rawShape)));
  }
  return SHAPE_IDS[rawShape] ?? 0;
}

function resolveShapeParam(shapeId, rawParam) {
  if (shapeId === 1) {
    // Torus tube thickness fraction in [0.16, 0.54]
    const p = rawParam == null ? 0.45 : Number(rawParam);
    if (!Number.isFinite(p)) return 0.33;
    return p > 1.0 ? Math.max(0.16, Math.min(0.54, p * 0.1)) : (0.16 + 0.38 * Math.max(0, Math.min(1, p)));
  }
  if (shapeId === 2) {
    // Galaxy spiral arm count in 2..5
    if (rawParam == null) return 3;
    const p = Number(rawParam);
    if (!Number.isFinite(p)) return 3;
    return p <= 1.0 ? Math.round(2 + 3 * Math.max(0, p)) : Math.max(2, Math.min(5, Math.round(p)));
  }
  if (shapeId === 3) {
    // Polar Rose petal count k in 3..7
    if (rawParam == null) return 5;
    const p = Number(rawParam);
    if (!Number.isFinite(p)) return 5;
    return p <= 1.0 ? Math.round(3 + 4 * Math.max(0, p)) : Math.max(3, Math.min(7, Math.round(p)));
  }
  if (shapeId === 7) {
    // 3D Torus Knot lobe count q in 3..5
    if (rawParam == null) return 3;
    const p = Number(rawParam);
    if (!Number.isFinite(p)) return 3;
    return p <= 1.0 ? Math.round(3 + 2 * Math.max(0, p)) : Math.max(3, Math.min(5, Math.round(p)));
  }
  return rawParam == null ? 0.5 : Number(rawParam) || 0.5;
}

export async function makeSwarm(device, format) {
  const module = device.createShaderModule({ label: "Essaim 2.5D Universel", code: swarmShader });
  const diag = await module.getCompilationInfo();
  const errs = diag.messages.filter(m => m.type === "error");
  if (errs.length) throw Error("swarm.wgsl: " + errs.map(e => e.lineNum + " · " + e.message).join("\n"));

  const [
    buildGeoPipe,
    sampleCdfPipe,
    webcamPdfPipe,
    scanRowsPipe,
    scanMarginalPipe,
    sampleCamCdfPipe,
    advancePipe,
    clearPipe,
    splatPipe,
    resolvePipe,
    downPipe,
    lightPipe,
    renderPipe,
    clearBinsPipe,
    countBinsPipe,
    prefixBinsPipe,
    scatterBinsPipe,
    splatSlicesPipe,
    resolveSlicesPipe,
    renderVolPipe
  ] = await Promise.all([
    device.createComputePipelineAsync({ label: "buildGeoGoals", layout: "auto", compute: { module, entryPoint: "buildGeoGoals" } }),
    device.createComputePipelineAsync({ label: "sampleCdfGoals", layout: "auto", compute: { module, entryPoint: "sampleCdfGoals" } }),
    device.createComputePipelineAsync({ label: "webcamPdf", layout: "auto", compute: { module, entryPoint: "webcamPdf" } }),
    device.createComputePipelineAsync({ label: "scanRowsCdf", layout: "auto", compute: { module, entryPoint: "scanRowsCdf" } }),
    device.createComputePipelineAsync({ label: "scanMarginalCdf", layout: "auto", compute: { module, entryPoint: "scanMarginalCdf" } }),
    device.createComputePipelineAsync({ label: "sampleCamCdfGoals", layout: "auto", compute: { module, entryPoint: "sampleCamCdfGoals" } }),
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
    }),
    device.createComputePipelineAsync({ label: "clearDepthBins", layout: "auto", compute: { module, entryPoint: "clearDepthBins" } }),
    device.createComputePipelineAsync({ label: "countDepthBins", layout: "auto", compute: { module, entryPoint: "countDepthBins" } }),
    device.createComputePipelineAsync({ label: "prefixSumBins", layout: "auto", compute: { module, entryPoint: "prefixSumBins" } }),
    device.createComputePipelineAsync({ label: "scatterSortedIdx", layout: "auto", compute: { module, entryPoint: "scatterSortedIdx" } }),
    device.createComputePipelineAsync({ label: "splatSlices", layout: "auto", compute: { module, entryPoint: "splatSlices" } }),
    device.createComputePipelineAsync({ label: "resolveSlices", layout: "auto", compute: { module, entryPoint: "resolveSlices" } }),
    device.createRenderPipelineAsync({
      label: "drawSwarmVol",
      layout: "auto",
      vertex: { module, entryPoint: "spriteSwarmVol" },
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

  const paramBuf = device.createBuffer({ size: 272, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const paramData = new Float32Array(68);
  const sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });

  // 1x1 dummy white texture bound to tex2 when logo tint is inactive.
  const dummyWhiteTex = device.createTexture({
    label: "swarmDummyWhite",
    size: [1, 1],
    format: "rgba8unorm",
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
  });
  device.queue.writeTexture({ texture: dummyWhiteTex }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1]);
  const dummyWhiteView = dummyWhiteTex.createView();

  // Fixed 320x200 density/lighting pyramid (~2.5 MB total).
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

  // Lazily allocated per-grain buffers (allocated only when swarm is active).
  let grainBuf = null;
  let goalBuf = null;
  let capacity = 0;
  let activeCount = 0;
  let initialized = false;
  let buildGeoBg = null;
  let splatBg = null;
  let renderBgPlain = null;
  let renderBgTint = null;
  let useTintBg = false;
  let useVol25d = false;
  let advanceBgs = new WeakMap();

  // Lazily allocated Volume 2.5D GPU Z-sort & 4-slice shadow buffers (0 bytes when volume25d is OFF!).
  let binHistBuf = null;
  let binOffBuf = null;
  let sortedIdxBuf = null;
  let sortedCapacity = 0;
  let sliceTex = null;
  let sliceView = null;
  let clearBinsBg = null;
  let countBinsBg = null;
  let prefixBinsBg = null;
  let scatterBinsBg = null;
  let splatSlicesBg = null;
  let resolveSlicesBg = null;
  let renderVolBgPlain = null;
  let renderVolBgTint = null;

  // Lazily allocated CPU-shape CDF buffers (320x200, Text & Logo modes).
  let cdfRowBuf = null;
  let cdfColBuf = null;
  let cdfReliefBuf = null;
  let sampleCdfBg = null;
  let tintTex = null;
  let tintView = null;

  // Lazily allocated 100% GPU Webcam CDF resources (160x100, Webcam mode).
  let camPdfBuf = null;
  let camColCdfBuf = null;
  let camRowSumsBuf = null;
  let camRowCdfBuf = null;
  let camReliefBuf = null;
  let camEmaTex = null;
  let camEmaViews = null;
  let camEmaIdx = 0;
  let scanRowsBg = null;
  let scanMarginalBg = null;
  let sampleCamCdfBg = null;
  let webcamPdfBgs = new WeakMap();

  // Shape & morph state.
  let currentShapeId = -1;
  let morphProgress = 1.0;
  let lastGeoKey = "";
  let lastShapeParam = NaN;
  let lastTextKey = "";
  let textShapeCache = null;
  let uploadedCdfVersion = -1;
  let logoSource = null;
  let logoMaskMode = "auto";
  let logoShape = null;
  let logoDirty = false;
  let camHasValidGoals = false;
  let objMesh = null;
  let objUploadedKey = "";

  function rebuildRenderBgs() {
    if (!grainBuf) return;
    renderBgPlain = device.createBindGroup({
      layout: renderPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 2, resource: sampler },
        { binding: 4, resource: { buffer: grainBuf } },
        { binding: 8, resource: lightView },
        { binding: 9, resource: densityViews[0] },
        { binding: 10, resource: dummyWhiteView }
      ]
    });
    if (tintView) {
      renderBgTint = device.createBindGroup({
        layout: renderPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 2, resource: sampler },
          { binding: 4, resource: { buffer: grainBuf } },
          { binding: 8, resource: lightView },
          { binding: 9, resource: densityViews[0] },
          { binding: 10, resource: tintView }
        ]
      });
    } else {
      renderBgTint = null;
    }
    rebuildVolRenderBgs();
  }

  function rebuildVolRenderBgs() {
    if (!grainBuf || !sortedIdxBuf || !sliceView) {
      renderVolBgPlain = null;
      renderVolBgTint = null;
      return;
    }
    renderVolBgPlain = device.createBindGroup({
      layout: renderVolPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 2, resource: sampler },
        { binding: 4, resource: { buffer: grainBuf } },
        { binding: 8, resource: lightView },
        { binding: 9, resource: densityViews[0] },
        { binding: 10, resource: dummyWhiteView },
        { binding: 11, resource: sliceView },
        { binding: 23, resource: { buffer: sortedIdxBuf } }
      ]
    });
    if (tintView) {
      renderVolBgTint = device.createBindGroup({
        layout: renderVolPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 2, resource: sampler },
          { binding: 4, resource: { buffer: grainBuf } },
          { binding: 8, resource: lightView },
          { binding: 9, resource: densityViews[0] },
          { binding: 10, resource: tintView },
          { binding: 11, resource: sliceView },
          { binding: 23, resource: { buffer: sortedIdxBuf } }
        ]
      });
    } else {
      renderVolBgTint = null;
    }
  }

  function ensureVol25dResources(cap) {
    if (!binHistBuf) {
      binHistBuf = device.createBuffer({ label: "swarmZHist", size: 64, usage: GPUBufferUsage.STORAGE });
      binOffBuf = device.createBuffer({ label: "swarmZOff", size: 64, usage: GPUBufferUsage.STORAGE });
      sliceTex = device.createTexture({
        label: "swarmZSlice4",
        size: [SPLAT_W, SPLAT_H],
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
      });
      sliceView = sliceTex.createView();
      clearBinsBg = device.createBindGroup({
        layout: clearBinsPipe.getBindGroupLayout(0),
        entries: [{ binding: 20, resource: { buffer: binHistBuf } }]
      });
      prefixBinsBg = device.createBindGroup({
        layout: prefixBinsPipe.getBindGroupLayout(0),
        entries: [
          { binding: 20, resource: { buffer: binHistBuf } },
          { binding: 21, resource: { buffer: binOffBuf } }
        ]
      });
      resolveSlicesBg = device.createBindGroup({
        layout: resolveSlicesPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 6, resource: { buffer: splatBuf } },
          { binding: 7, resource: sliceView }
        ]
      });
    }
    if (!sortedIdxBuf || sortedCapacity !== cap) {
      sortedIdxBuf?.destroy();
      sortedCapacity = cap;
      sortedIdxBuf = device.createBuffer({ label: "swarmSortedIdx", size: cap * 4, usage: GPUBufferUsage.STORAGE });
      countBinsBg = null;
      scatterBinsBg = null;
      splatSlicesBg = null;
    }
    if (grainBuf && !countBinsBg) {
      countBinsBg = device.createBindGroup({
        layout: countBinsPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 4, resource: { buffer: grainBuf } },
          { binding: 20, resource: { buffer: binHistBuf } }
        ]
      });
      scatterBinsBg = device.createBindGroup({
        layout: scatterBinsPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 4, resource: { buffer: grainBuf } },
          { binding: 21, resource: { buffer: binOffBuf } },
          { binding: 22, resource: { buffer: sortedIdxBuf } }
        ]
      });
      splatSlicesBg = device.createBindGroup({
        layout: splatSlicesPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 4, resource: { buffer: grainBuf } },
          { binding: 5, resource: { buffer: splatBuf } }
        ]
      });
      rebuildVolRenderBgs();
    }
  }

  function rebuildCdfBindGroups() {
    if (goalBuf && cdfRowBuf) {
      sampleCdfBg = device.createBindGroup({
        layout: sampleCdfPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 12, resource: { buffer: goalBuf } },
          { binding: 14, resource: { buffer: cdfRowBuf } },
          { binding: 15, resource: { buffer: cdfColBuf } },
          { binding: 16, resource: { buffer: cdfReliefBuf } }
        ]
      });
    }
    if (goalBuf && camRowCdfBuf) {
      sampleCamCdfBg = device.createBindGroup({
        layout: sampleCamCdfPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 12, resource: { buffer: goalBuf } },
          { binding: 14, resource: { buffer: camRowCdfBuf } },
          { binding: 15, resource: { buffer: camColCdfBuf } },
          { binding: 16, resource: { buffer: camReliefBuf } }
        ]
      });
    }
  }

  function ensureCapacity(count) {
    if (grainBuf && count <= capacity) return false;
    grainBuf?.destroy();
    goalBuf?.destroy();
    capacity = count > 524288 ? maxSwarmGrains : 524288;
    grainBuf = device.createBuffer({
      label: "swarmGrains",
      size: capacity * 32,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    });
    goalBuf = device.createBuffer({
      label: "swarmGoals",
      size: capacity * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    objUploadedKey = "";
    buildGeoBg = device.createBindGroup({
      layout: buildGeoPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 12, resource: { buffer: goalBuf } }
      ]
    });
    splatBg = device.createBindGroup({
      layout: splatPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramBuf } },
        { binding: 4, resource: { buffer: grainBuf } },
        { binding: 5, resource: { buffer: splatBuf } }
      ]
    });
    rebuildRenderBgs();
    rebuildCdfBindGroups();
    countBinsBg = null;
    scatterBinsBg = null;
    splatSlicesBg = null;
    advanceBgs = new WeakMap();
    initialized = false;
    return true;
  }

  function ensureCpuCdfResources() {
    if (cdfRowBuf) return;
    cdfRowBuf = device.createBuffer({
      label: "swarmCdfRow",
      size: SHAPE_H * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    cdfColBuf = device.createBuffer({
      label: "swarmCdfCol",
      size: SHAPE_W * SHAPE_H * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    cdfReliefBuf = device.createBuffer({
      label: "swarmCdfRelief",
      size: SHAPE_W * SHAPE_H * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    rebuildCdfBindGroups();
  }

  function ensureTintTexture() {
    if (tintTex) return;
    tintTex = device.createTexture({
      label: "swarmLogoTint",
      size: [SHAPE_W, SHAPE_H],
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
    });
    tintView = tintTex.createView();
    rebuildRenderBgs();
  }

  function uploadCpuShape(shape) {
    ensureCpuCdfResources();
    device.queue.writeBuffer(cdfRowBuf, 0, shape.rowCdf);
    device.queue.writeBuffer(cdfColBuf, 0, shape.colCdf);
    device.queue.writeBuffer(cdfReliefBuf, 0, shape.reliefData);
    if (shape.tintRgba) {
      ensureTintTexture();
      device.queue.writeTexture(
        { texture: tintTex },
        shape.tintRgba,
        { bytesPerRow: SHAPE_W * 4 },
        [SHAPE_W, SHAPE_H]
      );
    }
    uploadedCdfVersion = shape.version;
  }

  function ensureCamCdfResources() {
    if (camPdfBuf) return;
    const cellBytes = CAM_W * CAM_H * 4;
    camPdfBuf = device.createBuffer({ label: "swarmCamPdf", size: cellBytes, usage: GPUBufferUsage.STORAGE });
    camColCdfBuf = device.createBuffer({ label: "swarmCamColCdf", size: cellBytes, usage: GPUBufferUsage.STORAGE });
    camReliefBuf = device.createBuffer({ label: "swarmCamRelief", size: cellBytes, usage: GPUBufferUsage.STORAGE });
    camRowSumsBuf = device.createBuffer({ label: "swarmCamRowSums", size: CAM_H * 4, usage: GPUBufferUsage.STORAGE });
    camRowCdfBuf = device.createBuffer({ label: "swarmCamRowCdf", size: CAM_H * 4, usage: GPUBufferUsage.STORAGE });

    camEmaTex = [0, 1].map(idx =>
      device.createTexture({
        label: `swarmCamEma${idx}`,
        size: [CAM_W, CAM_H],
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
      })
    );
    camEmaViews = camEmaTex.map(t => t.createView());
    camEmaIdx = 0;

    scanRowsBg = device.createBindGroup({
      layout: scanRowsPipe.getBindGroupLayout(0),
      entries: [
        { binding: 15, resource: { buffer: camPdfBuf } },
        { binding: 17, resource: { buffer: camColCdfBuf } },
        { binding: 19, resource: { buffer: camRowSumsBuf } }
      ]
    });
    scanMarginalBg = device.createBindGroup({
      layout: scanMarginalPipe.getBindGroupLayout(0),
      entries: [
        { binding: 14, resource: { buffer: camRowSumsBuf } },
        { binding: 19, resource: { buffer: camRowCdfBuf } }
      ]
    });
    webcamPdfBgs = new WeakMap();
    rebuildCdfBindGroups();
  }

  function getWebcamPdfBg(camView, dstIdx) {
    let pair = webcamPdfBgs.get(camView);
    if (!pair) {
      pair = [0, 1].map(idx =>
        device.createBindGroup({
          layout: webcamPdfPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: paramBuf } },
            { binding: 2, resource: sampler },
            { binding: 7, resource: camEmaViews[idx] },
            { binding: 8, resource: camView },
            { binding: 9, resource: camEmaViews[1 - idx] },
            { binding: 17, resource: { buffer: camPdfBuf } },
            { binding: 18, resource: { buffer: camReliefBuf } }
          ]
        })
      );
      webcamPdfBgs.set(camView, pair);
    }
    return pair[dstIdx];
  }

  function setLogo(source, maskMode = "auto") {
    if (!source) {
      logoSource = null;
      logoShape = null;
      logoDirty = true;
      return null;
    }
    logoSource = source;
    logoMaskMode = maskMode || "auto";
    logoShape = buildLogoShape(source, logoMaskMode);
    logoDirty = true;
    return logoShape;
  }

  function setObj(objText) {
    const parsed = parseObjMesh(objText);
    if (!parsed) return null;
    objMesh = parsed;
    objUploadedKey = "";
    return { vCount: parsed.vCount, triCount: parsed.triCount };
  }

  function update(pass, velocityView, config, dt, time, reset, canvas, colors, camView = null, camFresh = false) {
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

    const shapeId = resolveShapeId(config.swarmShape ?? "star");
    const shapeParam = resolveShapeParam(shapeId, config.swarmShapeParam);
    const morphSpeed = Math.max(0.15, config.swarmMorphSpeed ?? 1.0);
    const camThreshold = Math.max(0.02, Math.min(0.95, config.swarmCamThreshold ?? 0.25));
    const camEdgeWeight = Math.max(0.0, Math.min(3.0, config.swarmCamEdge ?? 1.0));
    const logoColorMix = Math.max(0.0, Math.min(1.0, config.swarmLogoColor ?? 0.75));

    const shapeChanged = currentShapeId !== -1 && shapeId !== currentShapeId;
    let needGeoBuild = false;
    let needCdfSample = false;
    let needCamCdf = false;
    let startMorph = false;
    let gpuShapeId = shapeId;

    if (shapeId <= 3 || shapeId === 7) {
      const geoKey = `${shapeId}|${shapeParam.toFixed(4)}|${starRadius.toFixed(4)}|${haloRadius.toFixed(4)}`;
      if (shouldInit || shapeChanged || geoKey !== lastGeoKey) {
        needGeoBuild = true;
        if (!shouldInit && (shapeChanged || (shapeId !== 0 && shapeParam !== lastShapeParam))) {
          startMorph = true;
        }
        lastGeoKey = geoKey;
        lastShapeParam = shapeParam;
      }
    } else if (shapeId === 4) {
      // Live Text (CPU EDT + separable 2D CDF)
      const textStr = ((config.swarmText ?? "SILLAGE") + "").trim().slice(0, 20) || "SILLAGE";
      const fontStyle = config.swarmFont ?? config.swarmTextFont ?? "sans";
      const textKey = `${textStr}|${fontStyle}`;
      let textRebuilt = false;
      if (textKey !== lastTextKey || !textShapeCache) {
        textShapeCache = buildTextShape(textStr, fontStyle);
        lastTextKey = textKey;
        textRebuilt = true;
      }
      if (uploadedCdfVersion !== textShapeCache.version) {
        uploadCpuShape(textShapeCache);
        textRebuilt = true;
      }
      if (shouldInit || shapeChanged || textRebuilt) {
        needCdfSample = true;
        if (!shouldInit) startMorph = true;
      }
    } else if (shapeId === 5) {
      // SVG / PNG Logo (CPU EDT + CDF + optional RGBA tint)
      const requestedMask = config.swarmLogoMask ?? "auto";
      if (logoSource && requestedMask !== logoMaskMode) {
        logoMaskMode = requestedMask;
        logoShape = buildLogoShape(logoSource, logoMaskMode);
        logoDirty = true;
      }
      let activeShape = logoShape;
      if (!activeShape) {
        // Graceful fallback before the user drops a logo image
        if (!textShapeCache) {
          textShapeCache = buildTextShape("SILLAGE", "sans");
          lastTextKey = "SILLAGE|sans";
        }
        activeShape = textShapeCache;
      }
      let shapeUploaded = false;
      if (logoDirty || uploadedCdfVersion !== activeShape.version) {
        uploadCpuShape(activeShape);
        logoDirty = false;
        shapeUploaded = true;
      }
      if (shouldInit || shapeChanged || shapeUploaded) {
        needCdfSample = true;
        if (!shouldInit) startMorph = true;
      }
    } else if (shapeId === 6) {
      // 100% GPU Live Webcam Silhouette CDF (160x100)
      if (camView) {
        ensureCamCdfResources();
        if (camFresh || shouldInit || shapeChanged || !camHasValidGoals) {
          needCamCdf = true;
          camHasValidGoals = true;
        }
        if (!shouldInit && shapeChanged) {
          startMorph = true;
        }
      } else {
        // Camera not active yet: gracefully keep/seed star goals without running webcam kernels
        gpuShapeId = 0;
        if (shouldInit || shapeChanged) {
          needGeoBuild = true;
          if (!shouldInit && shapeChanged) startMorph = true;
        }
      }
    } else if (shapeId === 8) {
      // Imported 3D .OBJ mesh (pre-sampled once on CPU, 0 ms/frame afterwards!)
      if (!objMesh) objMesh = buildDefaultObjMesh();
      const objKey = `${objMesh.version}|${count}`;
      if (shouldInit || shapeChanged || objUploadedKey !== objKey) {
        const sampled = sampleObjGoals(objMesh, count);
        device.queue.writeBuffer(goalBuf, 0, sampled);
        objUploadedKey = objKey;
        if (!shouldInit) startMorph = true;
      }
    }

    currentShapeId = shapeId;

    // Manage staggered morph progress & mid-morph interruption capture.
    let initFlag = 0;
    if (shouldInit) {
      morphProgress = 1.0;
      initFlag = 1;
    } else if (startMorph) {
      if (morphProgress < 0.999) {
        initFlag = 2;
      }
      morphProgress = 0.0;
    }
    if (dt > 0 && morphProgress < 1.0) {
      morphProgress = Math.min(1.0, morphProgress + dt * 0.85 * morphSpeed);
    }

    const hasTintTex = shapeId === 5 && logoShape && logoShape.tintRgba && tintView ? 1 : 0;
    useTintBg = hasTintTex === 1 && !!renderBgTint;

    const volOn = !!config.volume25d;
    useVol25d = volOn;
    const camYaw = volOn ? ((config._camYaw ?? (config.volumeTiltX ?? 0)) * Math.PI) / 180 : 0;
    const camPitch = volOn ? ((config._camPitch ?? (config.volumeTiltY ?? 0)) * Math.PI) / 180 : 0;
    const depthScale = volOn ? Math.max(0.2, Math.min(2.4, config.volumeDepth ?? 1.0)) : 0;
    if (volOn) ensureVol25dResources(capacity);

    paramData.set([
      dt, time, count, initFlag,
      canvas.width, canvas.height, grainRadius, motionBlur,
      starRadius, haloRadius, elasticity, coupling,
      sunX, sunY, shadowStrength, dofStrength,
      opacity, phase, saturation, exposure,
      SPLAT_W, SPLAT_H, 1.6, camEdgeWeight
    ]);
    paramData.set(colors, 24);
    paramData.set([
      gpuShapeId, morphProgress, morphSpeed, shapeParam,
      1, hasTintTex, camThreshold, logoColorMix,
      camYaw, camPitch, depthScale, volOn ? 1 : 0
    ], 56);
    device.queue.writeBuffer(paramBuf, 0, paramData);

    // 0. Rebuild goalBuf ONLY when shape/param/text/logo changes or fresh webcam frame arrives.
    if (needGeoBuild) {
      pass.setPipeline(buildGeoPipe);
      pass.setBindGroup(0, buildGeoBg);
      pass.dispatchWorkgroups(Math.ceil(count / 128));
    } else if (needCdfSample && sampleCdfBg) {
      pass.setPipeline(sampleCdfPipe);
      pass.setBindGroup(0, sampleCdfBg);
      pass.dispatchWorkgroups(Math.ceil(count / 128));
    } else if (needCamCdf && camView && sampleCamCdfBg) {
      const dstEma = camEmaIdx;
      camEmaIdx = 1 - camEmaIdx;
      pass.setPipeline(webcamPdfPipe);
      pass.setBindGroup(0, getWebcamPdfBg(camView, dstEma));
      pass.dispatchWorkgroups(Math.ceil(CAM_W / 8), Math.ceil(CAM_H / 8));

      pass.setPipeline(scanRowsPipe);
      pass.setBindGroup(0, scanRowsBg);
      pass.dispatchWorkgroups(CAM_H);

      pass.setPipeline(scanMarginalPipe);
      pass.setBindGroup(0, scanMarginalBg);
      pass.dispatchWorkgroups(1);

      pass.setPipeline(sampleCamCdfPipe);
      pass.setBindGroup(0, sampleCamCdfBg);
      pass.dispatchWorkgroups(Math.ceil(count / 128));
    }

    if (!advanceBgs.has(velocityView)) {
      advanceBgs.set(velocityView, device.createBindGroup({
        layout: advancePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 1, resource: velocityView },
          { binding: 2, resource: sampler },
          { binding: 3, resource: { buffer: grainBuf } },
          { binding: 13, resource: { buffer: goalBuf } }
        ]
      }));
    }

    // 1. Advance grains (or seed directly from goalBuf on init)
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

    // 6. Optional Volume 2.5D: 16-slice GPU back-to-front Z-sort + 4-slice deep volumetric occlusion!
    if (volOn && countBinsBg && scatterBinsBg && splatSlicesBg) {
      const grainWG = Math.ceil(count / 128);
      pass.setPipeline(clearBinsPipe);
      pass.setBindGroup(0, clearBinsBg);
      pass.dispatchWorkgroups(1);

      pass.setPipeline(countBinsPipe);
      pass.setBindGroup(0, countBinsBg);
      pass.dispatchWorkgroups(grainWG);

      pass.setPipeline(prefixBinsPipe);
      pass.setBindGroup(0, prefixBinsBg);
      pass.dispatchWorkgroups(1);

      pass.setPipeline(scatterBinsPipe);
      pass.setBindGroup(0, scatterBinsBg);
      pass.dispatchWorkgroups(grainWG);

      // Reuse splatBuf to accumulate 4 depth slices into sliceTex (0 extra atomic buffer VRAM!)
      pass.setPipeline(clearPipe);
      pass.setBindGroup(0, clearBg);
      pass.dispatchWorkgroups(Math.ceil((SPLAT_W * SPLAT_H * 4) / 256));

      pass.setPipeline(splatSlicesPipe);
      pass.setBindGroup(0, splatSlicesBg);
      pass.dispatchWorkgroups(grainWG);

      pass.setPipeline(resolveSlicesPipe);
      pass.setBindGroup(0, resolveSlicesBg);
      pass.dispatchWorkgroups(Math.ceil(SPLAT_W / 8), Math.ceil(SPLAT_H / 8));
    }
  }

  function draw(pass) {
    if (!activeCount) return;
    if (useVol25d && (useTintBg ? renderVolBgTint : renderVolBgPlain)) {
      pass.setPipeline(renderVolPipe);
      pass.setBindGroup(0, useTintBg ? renderVolBgTint : renderVolBgPlain);
      pass.draw(6, activeCount);
      return;
    }
    const bg = useTintBg ? renderBgTint : renderBgPlain;
    if (!bg) return;
    pass.setPipeline(renderPipe);
    pass.setBindGroup(0, bg);
    pass.draw(6, activeCount);
  }

  // What a kept instant needs from this engine (see keepState in solver.js).
  // The targets are left out: another shape chosen since then makes the grains set off for it again.
  const keep = () => activeCount ? { gpu: [[grainBuf, activeCount * 32]], memo: { activeCount, currentShapeId, morphProgress } } : null;
  function recall(memo) { ({ activeCount, currentShapeId, morphProgress } = memo); }

  return { update, draw, isActive: () => activeCount > 0, setLogo, setObj, keep, recall };
}
