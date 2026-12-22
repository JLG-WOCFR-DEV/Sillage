// Solid obstacle SDF generator (analytical cylinder & NACA 2415 airfoil,
// exact 2D EDT for text and vehicle silhouettes, and GPU-stamped interactive
// wall/eraser strokes).

const obstacleShader = `
struct ObstacleParams {
  // type (0 none, 1 cylinder, 2 airfoil, 3+ rasterised: text and silhouettes), cx, cy, size (fraction of height)
  shape: vec4f,
  // angleRad, hasTextBase, strokeMode (+1 wall, -1 erase, 0 none), strokeRadius
  extra: vec4f,
  // start.xy, end.xy in UV [0, 1]
  stroke: vec4f,
}
@group(0) @binding(0) var<uniform> params: ObstacleParams;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var outTex: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var linSampler: sampler;

fn toPhys(uv: vec2f) -> vec2f {
  return (uv - 0.5) * vec2f(1.6, 1.0);
}

fn sdfCylinder(q: vec2f, center: vec2f, diameter: f32) -> f32 {
  return length(q - center) - 0.5 * diameter;
}

// Closed trailing-edge NACA 2415 airfoil (2% camber at 40% chord, 15% thickness).
fn airfoilHalfThick(t: f32) -> f32 {
  let u = clamp(t, 0.0, 1.0);
  let t2 = u * u;
  let t3 = t2 * u;
  let t4 = t2 * t2;
  return 5.0 * 0.15 * (0.2969 * sqrt(u) - 0.1260 * u - 0.3516 * t2 + 0.2843 * t3 - 0.1036 * t4);
}

fn airfoilCamber(t: f32) -> f32 {
  let u = clamp(t, 0.0, 1.0);
  let m = 0.02;
  let p = 0.4;
  if (u < p) {
    return (m / (p * p)) * (2.0 * p * u - u * u);
  }
  return (m / ((1.0 - p) * (1.0 - p))) * ((1.0 - 2.0 * p) + 2.0 * p * u - u * u);
}

fn sdfAirfoil(q: vec2f, center: vec2f, size: f32, angle: f32) -> f32 {
  let chord = size * 2.4;
  let d = q - center;
  let ca = cos(angle);
  let sa = sin(angle);
  // Positive angle pitches leading edge UP (-y in screen coordinates).
  let rx = d.x * ca + d.y * sa;
  let ry = -d.x * sa + d.y * ca;
  let lx = rx / chord + 0.35;
  let ly = -ry / chord; // +ly points up in aerodynamic coords

  // Exact minimum distance to upper/lower profile sampled robustly along chord
  // plus analytic sign test inside [0, 1].
  var inside = false;
  if (lx >= 0.0 && lx <= 1.0) {
    let yc = airfoilCamber(lx);
    let yt = airfoilHalfThick(lx);
    inside = abs(ly - yc) <= yt;
  }
  var best2 = 1e9;
  let tCenter = clamp(lx, 0.0, 1.0);
  // Coarse search across chord + refined search around local projection.
  for (var i = 0u; i <= 32u; i++) {
    let s = f32(i) / 32.0;
    let t = s * s; // clustered near leading edge where curvature is highest
    let yc = airfoilCamber(t);
    let yt = airfoilHalfThick(t);
    let dx = lx - t;
    let du = ly - (yc + yt);
    let dl = ly - (yc - yt);
    best2 = min(best2, dx * dx + du * du);
    best2 = min(best2, dx * dx + dl * dl);
  }
  for (var j = -6; j <= 6; j++) {
    let t = clamp(tCenter + f32(j) * 0.012, 0.0, 1.0);
    let yc = airfoilCamber(t);
    let yt = airfoilHalfThick(t);
    let dx = lx - t;
    let du = ly - (yc + yt);
    let dl = ly - (yc - yt);
    best2 = min(best2, dx * dx + du * du);
    best2 = min(best2, dx * dx + dl * dl);
  }
  let dist = sqrt(best2) * chord;
  return select(dist, -dist, inside);
}

fn sdfCapsule(q: vec2f, a: vec2f, b: vec2f, r: f32) -> f32 {
  let pa = q - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  return length(pa - ba * h) - r;
}

@compute @workgroup_size(8, 8)
fn buildBase(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(outTex);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let q = toPhys(uv);
  let kind = i32(params.shape.x + 0.5);
  var sdf = 2.0;
  if (kind == 1) {
    sdf = sdfCylinder(q, toPhys(params.shape.yz), params.shape.w);
  } else if (kind == 2) {
    sdf = sdfAirfoil(q, toPhys(params.shape.yz), params.shape.w, params.extra.x);
  } else if (kind >= 3 && params.extra.y > 0.5) {
    sdf = textureSampleLevel(srcTex, linSampler, uv, 0).g;
  }
  let isSolid = select(0.0, 1.0, sdf <= 0.0);
  textureStore(outTex, id.xy, vec4f(isSolid, sdf, 0.0, 1.0));
}

@compute @workgroup_size(8, 8)
fn stampStroke(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(outTex);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let q = toPhys(uv);
  let old = textureLoad(srcTex, vec2i(id.xy), 0);
  var sdf = old.g;
  let d = sdfCapsule(q, toPhys(params.stroke.xy), toPhys(params.stroke.zw), params.extra.w);
  if (params.extra.z > 0.5) {
    sdf = min(sdf, d);
  } else if (params.extra.z < -0.5) {
    sdf = max(sdf, -d);
  }
  let isSolid = select(0.0, 1.0, sdf <= 0.0);
  textureStore(outTex, id.xy, vec4f(isSolid, sdf, old.b, old.a));
}

@compute @workgroup_size(8, 8)
fn computeNormals(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(outTex);
  if (any(id.xy >= dims)) { return; }
  let p = vec2i(id.xy);
  let maxP = vec2i(dims) - 1;
  let c = textureLoad(srcTex, p, 0);
  let xl = textureLoad(srcTex, clamp(p - vec2i(1, 0), vec2i(0), maxP), 0).g;
  let xr = textureLoad(srcTex, clamp(p + vec2i(1, 0), vec2i(0), maxP), 0).g;
  let yt = textureLoad(srcTex, clamp(p - vec2i(0, 1), vec2i(0), maxP), 0).g;
  let yb = textureLoad(srcTex, clamp(p + vec2i(0, 1), vec2i(0), maxP), 0).g;
  let g = vec2f(xr - xl, yb - yt);
  let len = length(g);
  let n = select(vec2f(1.0, 0.0), g / len, len > 1e-6);
  textureStore(outTex, id.xy, vec4f(c.r, c.g, n.x, n.y));
}
`;

// Exact O(n) 1D squared Euclidean Distance Transform (Felzenszwalb & Huttenlocher 2012).
function edt1d(f, n, d, v, z) {
  let k = 0;
  v[0] = 0;
  z[0] = -1e20;
  z[1] = 1e20;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = 1e20;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dx = q - v[k];
    d[q] = dx * dx + f[v[k]];
  }
}

export function edt2d(grid, w, h) {
  const maxDim = Math.max(w, h);
  const f = new Float32Array(maxDim);
  const d = new Float32Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float32Array(maxDim + 1);
  const out = new Float32Array(w * h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) out[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) f[x] = out[row + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) out[row + x] = Math.sqrt(d[x]);
  }
  return out;
}

// Rasterize text into an exact signed distance field (physical height units)
// packed as Float16Array RGBA (isSolid, sdf, 0, 1).
export function floatToHalf(val) {
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  f32[0] = val;
  const x = u32[0];
  const sign = (x >> 16) & 0x8000;
  const exp = ((x >> 23) & 0xff) - 127 + 15;
  let mant = (x >> 13) & 0x03ff;
  if (exp <= 0) return sign;
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | mant;
}

function textFont(size, h) {
  return Math.max(12, Math.round(h * Math.max(0.10, Math.min(0.45, size * 1.65))));
}
function textLabel(text) {
  return (text || "SILLAGE").trim().slice(0, 18) || "SILLAGE";
}
let measureContext = null;
// Width of the text obstacle as a fraction of the domain width, for its handles.
function textWidth(text, size) {
  measureContext ??= document.createElement("canvas").getContext("2d");
  measureContext.font = `900 ${textFont(size, 200)}px "Inter", "Segoe UI", Arial, sans-serif`;
  return Math.min(.78, measureContext.measureText(textLabel(text)).width / 320);
}

// Vehicle and building silhouettes, side view, nose on the left (facing the wind).
// Coordinates run from 0 to `aspect` across and from 0 (top) to 1 (bottom), in body heights.
function wheel(ctx, x, y, r) { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, 2 * Math.PI); }
function poly(ctx, points) { ctx.moveTo(...points[0]); for (const q of points.slice(1)) ctx.lineTo(...q); ctx.closePath(); }
export const obstacleShapes = {
  car: { label: "Berline", ground: true, clearance: .1, aspect: 3.2, size: .17, reference: "height",
    draw(ctx) {
      ctx.moveTo(.06, .86);
      ctx.quadraticCurveTo(-.02, .78, .01, .6);
      ctx.quadraticCurveTo(.04, .47, .3, .44);
      ctx.lineTo(1.0, .4);
      ctx.quadraticCurveTo(1.12, .38, 1.22, .3);
      ctx.lineTo(1.55, .05);
      ctx.quadraticCurveTo(1.6, .02, 1.75, .02);
      ctx.lineTo(2.2, .03);
      ctx.quadraticCurveTo(2.35, .04, 2.45, .12);
      ctx.lineTo(2.82, .36);
      ctx.lineTo(3.12, .39);
      ctx.quadraticCurveTo(3.22, .42, 3.2, .62);
      ctx.lineTo(3.14, .84);
      ctx.closePath();
      wheel(ctx, .64, .79, .21); wheel(ctx, 2.6, .79, .21);
    } },
  sportscar: { label: "Sportive", ground: true, clearance: .08, aspect: 3.6, size: .13, reference: "height",
    draw(ctx) {
      ctx.moveTo(.02, .84);
      ctx.lineTo(0, .7);
      ctx.quadraticCurveTo(.1, .58, .5, .5);
      ctx.lineTo(1.25, .38);
      ctx.quadraticCurveTo(1.45, .33, 1.6, .2);
      ctx.lineTo(1.82, .05);
      ctx.quadraticCurveTo(1.95, .0, 2.2, .02);
      ctx.quadraticCurveTo(2.7, .1, 3.2, .34);
      ctx.lineTo(3.3, .22); ctx.lineTo(3.58, .2); ctx.lineTo(3.58, .29); ctx.lineTo(3.38, .4);
      ctx.lineTo(3.42, .72);
      ctx.lineTo(3.3, .84);
      ctx.closePath();
      wheel(ctx, .72, .78, .22); wheel(ctx, 2.85, .78, .22);
    } },
  truck: { label: "Camion", ground: true, clearance: .1, aspect: 4.6, size: .2, reference: "height",
    draw(ctx) {
      poly(ctx, [[0, .9], [0, .32], [.06, .22], [.18, .2], [.55, .2], [.72, .06], [.92, .02], [4.6, .02], [4.6, .8], [1.0, .8], [.95, .9]]);
      for (const x of [.42, 1.35, 3.85, 4.25]) wheel(ctx, x, .89, .11);
    } },
  ahmed: { label: "Corps d’Ahmed", ground: true, clearance: .17, aspect: 3.09, size: .17, reference: "height",
    // Ahmed body (1984): 25° rear slant and 50 mm ground clearance; the stilts are left out in 2D.
    draw(ctx) {
      const r = .296, bottom = .852, slantX = 3.09 - .595, slantY = .278;
      ctx.moveTo(r, 0);
      ctx.lineTo(slantX, 0);
      ctx.lineTo(3.09, slantY);
      ctx.lineTo(3.09, bottom);
      ctx.lineTo(r, bottom);
      ctx.arcTo(0, bottom, 0, bottom - r, r);
      ctx.lineTo(0, r);
      ctx.arcTo(0, 0, r, 0, r);
      ctx.closePath();
    } },
  airliner: { label: "Avion de ligne", ground: false, aspect: 5.4, size: .19, reference: "length",
    draw(ctx) {
      // Fuselage, tail cone and fin, and the wing root seen from the side.
      ctx.moveTo(0, .66);
      ctx.quadraticCurveTo(.02, .5, .3, .45);
      ctx.quadraticCurveTo(.45, .4, .7, .4);
      ctx.lineTo(4.2, .4);
      ctx.lineTo(4.62, 0);
      ctx.lineTo(5.05, 0);
      ctx.lineTo(5.4, .4);
      ctx.lineTo(5.4, .5);
      ctx.lineTo(4.4, .74);
      ctx.lineTo(.7, .86);
      ctx.quadraticCurveTo(.12, .86, 0, .66);
      ctx.closePath();
      poly(ctx, [[2.0, .82], [3.3, .78], [3.45, .86], [2.1, .9]]);
    } },
  rocket: { label: "Fusée", ground: false, aspect: 5, size: .15, reference: "length",
    draw(ctx) {
      ctx.moveTo(0, .5);
      ctx.quadraticCurveTo(.5, .32, 1.3, .32);
      ctx.lineTo(4.2, .32); ctx.lineTo(4.7, 0); ctx.lineTo(5, 0); ctx.lineTo(4.85, .32);
      ctx.lineTo(5, .32); ctx.lineTo(5, .68); ctx.lineTo(4.85, .68);
      ctx.lineTo(5, 1); ctx.lineTo(4.7, 1); ctx.lineTo(4.2, .68);
      ctx.lineTo(1.3, .68);
      ctx.quadraticCurveTo(.5, .68, 0, .5);
      ctx.closePath();
    } },
  buildings: { label: "Immeubles", ground: true, clearance: 0, aspect: 3, size: .36, reference: "height",
    draw(ctx) {
      for (const [x0, x1, top] of [[0, .38, .5], [.55, .95, 0], [1.15, 1.45, .32], [1.65, 2.25, .14], [2.5, 3, .58]]) {
        poly(ctx, [[x0, top], [x1, top], [x1, 1.05], [x0, 1.05]]);
      }
    } }
};

// Room kept between a narrow screen's edge and what a scene places, in widths of the domain.
const viewMargin = .05;

// Where an obstacle sits in the domain (UV, y down), and the box its handles show.
export function obstaclePlacement(config) {
  const type = config.obstacle ?? "none";
  const id = obstacleTypes[type] ?? 0;
  const tunnel = !!config.tunnel;
  const size = config.obstacleSize ?? 0.125;
  const shape = obstacleShapes[type] ?? null;
  const half = size / 2;
  let halfW = half / 1.6, offset = 0, aspect = 1;
  if (type === "airfoil") { aspect = 2.4; halfW = size * 2.4 / 3.2; offset = (.5 - .35) * size * 2.4 / 1.6; }
  else if (type === "text") { halfW = textWidth(config.obstacleText, size) / 2; aspect = halfW * 3.2 / Math.max(size, .01); }
  else if (shape) { aspect = shape.aspect; halfW = size * shape.aspect / 3.2; }
  let cx = config.obstacleX, cy = config.obstacleY;
  if (!Number.isFinite(cx)) {
    // Ground models start clear of the scene title, in the lower left corner.
    cx = id === 3 ? (tunnel ? 0.45 : 0.5) : !tunnel ? 0.5 : shape ? Math.max(.25, Math.min(.55, (shape.ground ? .2 : .13) + halfW)) : 0.25;
  }
  // On a narrow screen the sides of the domain are cut off: the model's own place stays in view (clear of the
  // tool rail), unless it stands upstream of a cloth or of rigid bodies, which it must not run into.
  const span = config.viewSpan ?? 1;
  if (id && span < 1 && !Number.isFinite(config.obstacleX) && !config.ribbonsEnabled && !config.rigidsEnabled) {
    cx = Math.max(cx, Math.min(.5, .5 - span / 2 + viewMargin + halfW) - offset);
  }
  if (!Number.isFinite(cy)) {
    // Ground vehicles ride at their clearance (a fraction of the body height,
    // at least two cells): in 2D, wheels on the floor would seal the underbody.
    cy = shape?.ground && tunnel ? 1 - half - (shape.clearance ? Math.max(.01, shape.clearance * size) : 0) : tunnel ? 0.495 : 0.5;
  }
  const angle = ((config.obstacleAngle ?? 0) * Math.PI) / 180;
  return { type, id, cx, cy, size, angle, aspect, shape,
    box: { x0: cx - halfW + offset, x1: cx + halfW + offset, y0: cy - half, y1: cy + half } };
}

function rasterizeSdf(paint, w, h) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.fillStyle = "#ffffff";
  paint(ctx);
  ctx.restore();
  const img = ctx.getImageData(0, 0, w, h).data;
  const INF = 1e9;
  const outside = new Float32Array(w * h);
  const inside = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const solid = img[i * 4 + 3] >= 128;
    outside[i] = solid ? 0 : INF;
    inside[i] = solid ? INF : 0;
  }
  const dOut = edt2d(outside, w, h);
  const dIn = edt2d(inside, w, h);
  const packed = new Uint16Array(w * h * 4);
  const hZero = floatToHalf(0);
  const hOne = floatToHalf(1);
  for (let i = 0; i < w * h; i++) {
    const a = img[i * 4 + 3] / 255;
    // Sub-pixel edge refinement using anti-aliased glyph coverage for razor-sharp SDF contours.
    let distPx = dOut[i] - dIn[i];
    if (a > 0 && a < 1) {
      distPx = 0.5 - a;
    } else if (distPx > 0) {
      distPx -= 0.5;
    } else {
      distPx += 0.5;
    }
    const sdf = distPx / h;
    const solid = sdf <= 0;
    packed[i * 4] = solid ? hOne : hZero;
    packed[i * 4 + 1] = floatToHalf(sdf);
    packed[i * 4 + 2] = hZero;
    packed[i * 4 + 3] = hOne;
  }
  return packed;
}

function rasterizeTextSdf(text, cx, cy, size, angleRad, w, h) {
  return rasterizeSdf(ctx => {
    const label = textLabel(text);
    ctx.translate(cx * w, cy * h);
    ctx.rotate(angleRad);
    ctx.font = `900 ${textFont(size, h)}px "Inter", "Segoe UI", Arial, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const measured = ctx.measureText(label).width;
    const maxW = w * 0.78;
    if (measured > maxW) ctx.scale(maxW / measured, maxW / measured);
    ctx.fillText(label, 0, 0);
  }, w, h);
}

function rasterizeShapeSdf(shape, cx, cy, size, angleRad, w, h) {
  return rasterizeSdf(ctx => {
    const px = size * h;
    ctx.translate(cx * w, cy * h);
    ctx.rotate(angleRad);
    ctx.scale(px, px);
    ctx.translate(-shape.aspect / 2, -.5);
    ctx.beginPath();
    shape.draw(ctx);
    ctx.fill("nonzero");
  }, w, h);
}

// Thumbnails of the models for the interface, drawn from the same profiles as
// the solid: a lit silhouette, the ground for road vehicles and streamlines
// bending around the body. Cached as data URLs.
const previewCache = new Map();
function nacaPath(ctx) {
  const m = .02, p = .4, t = .15, n = 48, up = [], lo = [];
  for (let i = 0; i <= n; i++) {
    const x = (1 - Math.cos(Math.PI * i / n)) / 2;
    const yt = 5 * t * (.2969 * Math.sqrt(x) - .126 * x - .3516 * x * x + .2843 * x ** 3 - .1036 * x ** 4);
    const yc = x < p ? m / (p * p) * (2 * p * x - x * x) : m / ((1 - p) ** 2) * (1 - 2 * p + 2 * p * x - x * x);
    up.push([x, -(yc + yt)]); lo.push([x, -(yc - yt)]);
  }
  ctx.moveTo(...up[0]);
  for (const q of up.slice(1)) ctx.lineTo(...q);
  for (const q of lo.reverse()) ctx.lineTo(...q);
  ctx.closePath();
}
export function modelPreview(type, w = 132, h = 66) {
  const key = type + w + "x" + h;
  if (previewCache.has(key)) return previewCache.get(key);
  const dpr = 2, canvas = document.createElement("canvas");
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  const shape = obstacleShapes[type];
  // Body box in pixels: width = aspect × height, fitted to the frame.
  const aspect = shape?.aspect ?? (type === "airfoil" ? 1 / .22 : type === "text" ? 2.2 : 1);
  const ground = !!shape?.ground;
  const bodyH = Math.min(h * (ground ? .6 : .56), w * .74 / aspect), bodyW = bodyH * aspect;
  const floorY = h - 9;
  const cx = w / 2, cy = ground ? floorY - (shape.clearance ?? 0) * bodyH - bodyH / 2 : h / 2;
  const x0 = cx - bodyW / 2, y0 = cy - bodyH / 2;

  // Streamlines, pushed away from the body and settling downstream.
  ctx.lineCap = "round";
  const lines = ground ? [.16, .3, .44, .58] : [.14, .28, .42, .58, .72, .86];
  for (const f of lines) {
    const base = f * (ground ? floorY : h);
    const away = base < cy ? -1 : 1, dist = Math.abs(base - cy);
    const lift = type === "none" ? 0 : Math.max(0, bodyH * .62 - dist * .45) * away;
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, "rgba(120,220,255,0)"); grad.addColorStop(.18, "rgba(120,220,255,.55)");
    grad.addColorStop(.8, "rgba(120,220,255,.4)"); grad.addColorStop(1, "rgba(120,220,255,0)");
    ctx.strokeStyle = grad; ctx.lineWidth = 1.1;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 2) {
      const u = (x - cx) / (bodyW * .62 + 6);
      const y = base + lift * Math.exp(-u * u) * (u > 0 ? .75 : 1);
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  if (ground) {
    ctx.fillStyle = "rgba(255,255,255,.06)"; ctx.fillRect(0, floorY, w, h - floorY);
    ctx.strokeStyle = "rgba(255,255,255,.45)"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(4, floorY + .5); ctx.lineTo(w - 4, floorY + .5); ctx.stroke();
    ctx.setLineDash([5, 4]); ctx.strokeStyle = "rgba(255,255,255,.18)";
    ctx.beginPath(); ctx.moveTo(4, floorY + 4.5); ctx.lineTo(w - 4, floorY + 4.5); ctx.stroke(); ctx.setLineDash([]);
  }
  if (type === "none") { previewCache.set(key, canvas.toDataURL()); return previewCache.get(key); }

  // The body: brushed-metal gradient, a cool rim light and a soft glow.
  ctx.save();
  ctx.beginPath();
  if (shape) { ctx.translate(x0, y0); ctx.scale(bodyH, bodyH); shape.draw(ctx); }
  else if (type === "cylinder") ctx.arc(cx, cy, bodyH / 2, 0, 2 * Math.PI);
  else if (type === "airfoil") { ctx.translate(x0, cy); ctx.rotate(-.12); ctx.scale(bodyW, bodyW); nacaPath(ctx); }
  ctx.restore();
  const body = ctx.createLinearGradient(0, y0, 0, y0 + bodyH);
  body.addColorStop(0, "#f7f9ff"); body.addColorStop(.45, "#c9d0df"); body.addColorStop(1, "#6f788d");
  if (type === "text") {
    ctx.font = `900 ${bodyH * 1.05}px "Inter", "Segoe UI", Arial, sans-serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(110,210,255,.55)"; ctx.shadowBlur = 8;
    ctx.fillStyle = body; ctx.fillText("Aa", cx, cy + 1);
  } else {
    ctx.shadowColor = "rgba(110,210,255,.5)"; ctx.shadowBlur = 8;
    ctx.fillStyle = body; ctx.fill("nonzero");
    ctx.shadowBlur = 0;
    const rim = ctx.createLinearGradient(0, y0, 0, y0 + bodyH);
    rim.addColorStop(0, "rgba(255,255,255,.95)"); rim.addColorStop(1, "rgba(150,210,255,.25)");
    ctx.strokeStyle = rim; ctx.lineWidth = 1; ctx.stroke();
  }
  const url = canvas.toDataURL();
  previewCache.set(key, url);
  return url;
}

export const obstacleTypes = { none: 0, cylinder: 1, airfoil: 2, text: 3, car: 4, sportscar: 5, truck: 6, ahmed: 7, airliner: 8, rocket: 9, buildings: 10 };

export async function makeObstacles(device) {
  const module = device.createShaderModule({ label: "Obstacles SDF", code: obstacleShader });
  const diag = await module.getCompilationInfo();
  const errs = diag.messages.filter(m => m.type === "error");
  if (errs.length) throw Error("obstacles.wgsl: " + errs.map(e => e.lineNum + " " + e.message).join("\n"));

  const [buildBase, stampStroke, computeNormals] = await Promise.all([
    device.createComputePipelineAsync({ label: "buildBaseSolid", layout: "auto", compute: { module, entryPoint: "buildBase" } }),
    device.createComputePipelineAsync({ label: "stampSolidStroke", layout: "auto", compute: { module, entryPoint: "stampStroke" } }),
    device.createComputePipelineAsync({ label: "computeSolidNormals", layout: "auto", compute: { module, entryPoint: "computeNormals" } })
  ]);

  const paramBuf = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });
  const data = new Float32Array(12);

  let width = 0, height = 0;
  let solidTex = null, scratchTex = null, textTex = null;
  let solidView = null, scratchView = null, textView = null;
  let lastKey = "";
  let lastTextKey = "";
  let lastStrokeVersion = -1;
  let lastStrokeCount = 0;

  function allocate(w, h) {
    if (width === w && height === h && solidTex) return false;
    solidTex?.destroy(); scratchTex?.destroy(); textTex?.destroy();
    width = w; height = h;
    const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC;
    solidTex = device.createTexture({ label: "solid", size: [w, h], format: "rgba16float", usage });
    scratchTex = device.createTexture({ label: "solidScratch", size: [w, h], format: "rgba16float", usage });
    textTex = device.createTexture({ label: "solidText", size: [w, h], format: "rgba16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    solidView = solidTex.createView();
    scratchView = scratchTex.createView();
    textView = textTex.createView();
    lastKey = "";
    lastTextKey = "";
    lastStrokeVersion = -1;
    lastStrokeCount = 0;
    return true;
  }

  function dispatch(encoder, pipeline, srcView, dstView, uniformValues) {
    const entries = [
      { binding: 1, resource: srcView },
      { binding: 2, resource: dstView }
    ];
    if (pipeline !== computeNormals) {
      device.queue.writeBuffer(paramBuf, 0, uniformValues);
      entries.unshift({ binding: 0, resource: { buffer: paramBuf } });
    }
    if (pipeline === buildBase) entries.push({ binding: 3, resource: sampler });
    const pass = encoder.beginComputePass();
    const bg = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    pass.end();
  }

  function finishNormals(fromScratch, uniformValues) {
    const enc = device.createCommandEncoder();
    if (fromScratch) {
      dispatch(enc, computeNormals, scratchView, solidView, uniformValues);
    } else {
      dispatch(enc, computeNormals, solidView, scratchView, uniformValues);
      enc.copyTextureToTexture({ texture: scratchTex }, { texture: solidTex }, [width, height]);
    }
    device.queue.submit([enc.finish()]);
  }

  // Ensures the canonical solid texture matches current config & drawn wall strokes.
  // Returns { view, texture, changed, active }.
  function sync(grid, config) {
    const [w, h] = grid;
    const resized = allocate(w, h);
    const place = obstaclePlacement(config);
    const typeName = place.type, typeId = place.id;
    const { cx, cy, size } = place;
    const angleRad = place.angle;
    const text = config.obstacleText ?? "SILLAGE";
    const strokes = config.wallStrokes ?? [];
    const strokeVersion = config.wallVersion ?? 0;

    const baseKey = `${w}x${h}|${typeId}|${cx.toFixed(4)}|${cy.toFixed(4)}|${size.toFixed(4)}|${angleRad.toFixed(4)}|${typeId === 3 ? text : typeName}`;
    const active = typeId !== 0 || strokes.length > 0;

    const baseChanged = resized || baseKey !== lastKey || strokeVersion !== lastStrokeVersion;
    const incremental = !baseChanged && strokes.length > lastStrokeCount;

    if (!baseChanged && !incremental) {
      return { view: solidView, texture: solidTex, changed: false, active };
    }

    if (baseChanged) {
      if (typeId >= 3) {
        const tKey = `${w}x${h}|${typeName}|${cx.toFixed(4)}|${cy.toFixed(4)}|${size.toFixed(4)}|${angleRad.toFixed(4)}|${text}`;
        if (tKey !== lastTextKey) {
          const packed = typeId === 3 ? rasterizeTextSdf(text, cx, cy, size, angleRad, w, h)
            : rasterizeShapeSdf(place.shape, cx, cy, size, angleRad, w, h);
          device.queue.writeTexture({ texture: textTex }, packed, { bytesPerRow: w * 8 }, [w, h]);
          lastTextKey = tKey;
        }
      }
      data.set([typeId, cx, cy, size, angleRad, typeId >= 3 ? 1 : 0, 0, 0, 0, 0, 0, 0]);
      const enc0 = device.createCommandEncoder();
      dispatch(enc0, buildBase, textView, scratchView, data);
      device.queue.submit([enc0.finish()]);
      let inScratch = true;
      for (const s of strokes) {
        data.set([typeId, cx, cy, size, angleRad, 0, s.mode, s.radius, s.start[0], s.start[1], s.end[0], s.end[1]]);
        const enc = device.createCommandEncoder();
        dispatch(enc, stampStroke, inScratch ? scratchView : solidView, inScratch ? solidView : scratchView, data);
        device.queue.submit([enc.finish()]);
        inScratch = !inScratch;
      }
      finishNormals(inScratch, data);
      lastKey = baseKey;
      lastStrokeVersion = strokeVersion;
      lastStrokeCount = strokes.length;
      return { view: solidView, texture: solidTex, changed: true, active };
    }

    let inScratch = false;
    for (let i = lastStrokeCount; i < strokes.length; i++) {
      const s = strokes[i];
      data.set([typeId, cx, cy, size, angleRad, 0, s.mode, s.radius, s.start[0], s.start[1], s.end[0], s.end[1]]);
      const enc = device.createCommandEncoder();
      dispatch(enc, stampStroke, inScratch ? scratchView : solidView, inScratch ? solidView : scratchView, data);
      device.queue.submit([enc.finish()]);
      inScratch = !inScratch;
    }
    finishNormals(inScratch, data);
    lastStrokeCount = strokes.length;
    return { view: solidView, texture: solidTex, changed: true, active };
  }

  return {
    sync,
    getView: () => solidView,
    getTexture: () => solidTex
  };
}
