// Solid obstacle SDF generator (analytical cylinder & NACA 2415 airfoil,
// exact 2D EDT for text, and GPU-stamped interactive wall/eraser strokes).

const obstacleShader = `
struct ObstacleParams {
  // type (0 none, 1 cylinder, 2 airfoil, 3 text), cx, cy, size (fraction of height)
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
  } else if (kind == 3 && params.extra.y > 0.5) {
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

function edt2d(grid, w, h) {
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
function floatToHalf(val) {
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

function rasterizeTextSdf(text, cx, cy, size, angleRad, w, h) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.clearRect(0, 0, w, h);
  const label = (text || "SILLAGE").trim().slice(0, 18) || "SILLAGE";
  const fontPx = Math.max(12, Math.round(h * Math.max(0.10, Math.min(0.45, size * 1.65))));
  ctx.save();
  ctx.translate(cx * w, cy * h);
  ctx.rotate(angleRad);
  ctx.font = `900 ${fontPx}px "Inter", "Segoe UI", Arial, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const measured = ctx.measureText(label).width;
  const maxW = w * 0.78;
  if (measured > maxW) ctx.scale(maxW / measured, maxW / measured);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(label, 0, 0);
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

export const obstacleTypes = { none: 0, cylinder: 1, airfoil: 2, text: 3 };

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
    const typeName = config.obstacle ?? "none";
    const typeId = obstacleTypes[typeName] ?? 0;
    const cx = config.obstacleX ?? (typeId === 3 ? (config.tunnel ? 0.45 : 0.5) : (config.tunnel ? 0.25 : 0.5));
    const cy = config.obstacleY ?? (config.tunnel ? 0.495 : 0.5);
    const size = config.obstacleSize ?? 0.125;
    const angleRad = ((config.obstacleAngle ?? 0) * Math.PI) / 180;
    const text = config.obstacleText ?? "SILLAGE";
    const strokes = config.wallStrokes ?? [];
    const strokeVersion = config.wallVersion ?? 0;

    const baseKey = `${w}x${h}|${typeId}|${cx.toFixed(4)}|${cy.toFixed(4)}|${size.toFixed(4)}|${angleRad.toFixed(4)}|${typeId === 3 ? text : ""}`;
    const active = typeId !== 0 || strokes.length > 0;

    const baseChanged = resized || baseKey !== lastKey || strokeVersion !== lastStrokeVersion;
    const incremental = !baseChanged && strokes.length > lastStrokeCount;

    if (!baseChanged && !incremental) {
      return { view: solidView, texture: solidTex, changed: false, active };
    }

    if (baseChanged) {
      if (typeId === 3) {
        const tKey = `${w}x${h}|${cx.toFixed(4)}|${cy.toFixed(4)}|${size.toFixed(4)}|${angleRad.toFixed(4)}|${text}`;
        if (tKey !== lastTextKey) {
          const packed = rasterizeTextSdf(text, cx, cy, size, angleRad, w, h);
          device.queue.writeTexture({ texture: textTex }, packed, { bytesPerRow: w * 8 }, [w, h]);
          lastTextKey = tKey;
        }
      }
      data.set([typeId, cx, cy, size, angleRad, typeId === 3 ? 1 : 0, 0, 0, 0, 0, 0, 0]);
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
