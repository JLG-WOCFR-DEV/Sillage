// CPU 2D Signed Distance Field (EDT) relief & separable 2D CDF builders
// for Universal 2.5D Volumetric Swarm shapes (Live Text & SVG/PNG/WebP Logos).

import { edt2d } from "./obstacles.js";

export const SHAPE_W = 320;
export const SHAPE_H = 200;

let nextVersion = 1;
let scratchCanvas = null;
let scratchCtx = null;

function getScratchContext() {
  if (!scratchCtx) {
    if (typeof document !== "undefined") {
      scratchCanvas = document.createElement("canvas");
      scratchCanvas.width = SHAPE_W;
      scratchCanvas.height = SHAPE_H;
    } else if (typeof OffscreenCanvas !== "undefined") {
      scratchCanvas = new OffscreenCanvas(SHAPE_W, SHAPE_H);
    } else {
      throw new Error("Canvas 2D unavailable for swarm shape rasterization");
    }
    scratchCtx = scratchCanvas.getContext("2d", { willReadFrequently: true });
  }
  scratchCtx.setTransform(1, 0, 0, 1, 0, 0);
  scratchCtx.clearRect(0, 0, SHAPE_W, SHAPE_H);
  return scratchCtx;
}

function clamp01(x) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function fontDeclaration(fontStyle, px) {
  switch (fontStyle) {
    case "serif":
      return `900 ${px}px "Playfair Display", Georgia, "Times New Roman", serif`;
    case "mono":
      return `800 ${px}px "JetBrains Mono", "Cascadia Code", Consolas, "Courier New", monospace`;
    case "sans":
    default:
      return `900 ${px}px "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif`;
  }
}

// Compute exact 2D EDT relief z(x, y) = pow(clamp(-sdf / maxThick, 0, 1), 0.55)
// and separable 2D CDF (rowCdf[H], colCdf[W * H]) from a per-pixel coverage/weight array.
function buildEdtAndCdf(weights, w, h, solidThreshold, edgeEmphasis, floorReliefFromWeight = false) {
  const n = w * h;
  const INF = 1e9;
  const outside = new Float32Array(n);
  const inside = new Float32Array(n);
  let solidCount = 0;

  for (let i = 0; i < n; i++) {
    const isSolid = weights[i] >= solidThreshold;
    if (isSolid) solidCount++;
    outside[i] = isSolid ? 0 : INF;
    inside[i] = isSolid ? INF : 0;
  }

  // Fallback to a centered soft medallion if input mask is completely empty.
  if (solidCount < 4) {
    const cx = w * 0.5;
    const cy = h * 0.5;
    const rad = Math.min(w, h) * 0.34;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const cov = clamp01(1.0 - (d - rad) * 0.5);
        weights[idx] = cov;
        const isSolid = cov >= 0.5;
        outside[idx] = isSolid ? 0 : INF;
        inside[idx] = isSolid ? INF : 0;
      }
    }
  }

  const dOut = edt2d(outside, w, h);
  const dIn = edt2d(inside, w, h);

  const sdfPx = new Float32Array(n);
  let maxDepthPx = 0;
  for (let i = 0; i < n; i++) {
    const a = weights[i];
    let dist = dOut[i] - dIn[i];
    if (a > 0.01 && a < 0.99 && Math.abs(dist) <= 1.5) {
      dist = 0.5 - a;
    } else if (dist > 0) {
      dist -= 0.5;
    } else {
      dist += 0.5;
    }
    sdfPx[i] = dist;
    if (-dist > maxDepthPx) maxDepthPx = -dist;
  }

  // Sculpted bevel/dome thickness capped so wide filled shapes keep pronounced ridges while thin strokes stay full-height.
  const maxThick = Math.max(2.5, Math.min(maxDepthPx, 24.0));
  const reliefData = new Float32Array(n);
  const rowCdf = new Float32Array(h);
  const colCdf = new Float32Array(n);
  const rowSums = new Float32Array(h);

  let totalMass = 0;
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    let rowSum = 0;
    for (let x = 0; x < w; x++) {
      const idx = rowOff + x;
      const wVal = weights[idx];
      const negSdf = Math.max(0, -sdfPx[idx]);
      let z = Math.pow(clamp01(negSdf / maxThick), 0.55);
      if (floorReliefFromWeight) {
        z = Math.max(z, Math.pow(clamp01(wVal), 0.7) * 0.85);
      }
      reliefData[idx] = z;

      // Slight contour emphasis near the boundary for razor-crisp glyph & logo silhouettes.
      const edgeBoost = wVal > 0.02 ? 1.0 + edgeEmphasis * Math.exp(-negSdf / 2.2) : 0.0;
      const pdf = wVal * edgeBoost;
      rowSum += pdf;
      colCdf[idx] = rowSum;
    }

    rowSums[y] = rowSum;
    totalMass += rowSum;

    if (rowSum > 1e-8) {
      const invRow = 1.0 / rowSum;
      for (let x = 0; x < w - 1; x++) {
        colCdf[rowOff + x] *= invRow;
      }
      colCdf[rowOff + w - 1] = 1.0;
    } else {
      const invW = 1.0 / w;
      for (let x = 0; x < w - 1; x++) {
        colCdf[rowOff + x] = (x + 1) * invW;
      }
      colCdf[rowOff + w - 1] = 1.0;
    }
  }

  if (totalMass > 1e-8) {
    const invTotal = 1.0 / totalMass;
    let acc = 0;
    for (let y = 0; y < h - 1; y++) {
      acc += rowSums[y];
      rowCdf[y] = acc * invTotal;
    }
    rowCdf[h - 1] = 1.0;
  } else {
    const invH = 1.0 / h;
    for (let y = 0; y < h - 1; y++) {
      rowCdf[y] = (y + 1) * invH;
    }
    rowCdf[h - 1] = 1.0;
  }

  return { rowCdf, colCdf, reliefData };
}

// Dilate RGB colors into immediate transparent neighbors (leaving alpha untouched)
// so bilinear texture filtering in spriteSwarm never picks up black halo fringes at logo edges.
function dilateTransparentRgb(rgba, w, h, passes = 2) {
  const src = new Uint8Array(rgba);
  const dst = new Uint8Array(rgba);
  let cur = src;
  let nxt = dst;
  for (let p = 0; p < passes; p++) {
    nxt.set(cur);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        if (cur[idx + 3] >= 24) continue;
        let r = 0, g = 0, b = 0, cnt = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= w) continue;
            const nIdx = (ny * w + nx) * 4;
            if (cur[nIdx + 3] >= 24) {
              r += cur[nIdx];
              g += cur[nIdx + 1];
              b += cur[nIdx + 2];
              cnt++;
            }
          }
        }
        if (cnt > 0) {
          nxt[idx] = Math.round(r / cnt);
          nxt[idx + 1] = Math.round(g / cnt);
          nxt[idx + 2] = Math.round(b / cnt);
        }
      }
    }
    const tmp = cur;
    cur = nxt;
    nxt = tmp;
  }
  // Restore original alpha channel while keeping dilated border RGB.
  for (let i = 3; i < rgba.length; i += 4) {
    cur[i] = rgba[i];
  }
  return cur;
}

export function buildTextShape(text, fontStyle = "sans") {
  const label = ((text ?? "SILLAGE") + "").trim().slice(0, 20) || "SILLAGE";
  const style = fontStyle === "serif" || fontStyle === "mono" ? fontStyle : "sans";
  const ctx = getScratchContext();

  // Measure at reference size and auto-fit cleanly to ~78% of canvas width (and <= 68% height).
  const refPx = 100;
  ctx.font = fontDeclaration(style, refPx);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const refMetrics = ctx.measureText(label);
  const refW = Math.max(1, refMetrics.width);
  let fontPx = Math.floor((refPx * (SHAPE_W * 0.78)) / refW);
  fontPx = Math.max(18, Math.min(134, fontPx));

  ctx.font = fontDeclaration(style, fontPx);
  const finalMetrics = ctx.measureText(label);
  const maxW = SHAPE_W * 0.80;
  const maxH = SHAPE_H * 0.72;
  const ascent = finalMetrics.actualBoundingBoxAscent || fontPx * 0.72;
  const descent = finalMetrics.actualBoundingBoxDescent || fontPx * 0.22;
  const glyphH = Math.max(1, ascent + descent);

  let scale = 1.0;
  if (finalMetrics.width > maxW) scale = Math.min(scale, maxW / finalMetrics.width);
  if (glyphH > maxH) scale = Math.min(scale, maxH / glyphH);

  // Vertically center using exact glyph ink bounding box when available.
  const yBias = (ascent - descent) * 0.5;
  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.translate(SHAPE_W * 0.5, SHAPE_H * 0.5);
  if (scale < 1.0) ctx.scale(scale, scale);
  ctx.fillText(label, 0, yBias - fontPx * 0.02);
  ctx.restore();

  const img = ctx.getImageData(0, 0, SHAPE_W, SHAPE_H).data;
  const weights = new Float32Array(SHAPE_W * SHAPE_H);
  for (let i = 0; i < weights.length; i++) {
    weights[i] = img[i * 4 + 3] / 255.0;
  }

  const { rowCdf, colCdf, reliefData } = buildEdtAndCdf(weights, SHAPE_W, SHAPE_H, 0.45, 0.48, false);
  return {
    width: SHAPE_W,
    height: SHAPE_H,
    rowCdf,
    colCdf,
    reliefData,
    tintRgba: null,
    version: nextVersion++
  };
}

export function buildLogoShape(imageSource, maskMode = "auto") {
  const ctx = getScratchContext();
  const mode = maskMode === "alpha" || maskMode === "luma" || maskMode === "edges" ? maskMode : "auto";

  if (imageSource) {
    const srcW = imageSource.naturalWidth || imageSource.videoWidth || imageSource.width || SHAPE_W;
    const srcH = imageSource.naturalHeight || imageSource.videoHeight || imageSource.height || SHAPE_H;
    if (srcW > 0 && srcH > 0) {
      // Fit centered with 10% margin on every side (80% inner box).
      const availW = SHAPE_W * 0.80;
      const availH = SHAPE_H * 0.80;
      const scale = Math.min(availW / srcW, availH / srcH);
      const drawW = srcW * scale;
      const drawH = srcH * scale;
      const dx = (SHAPE_W - drawW) * 0.5;
      const dy = (SHAPE_H - drawH) * 0.5;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(imageSource, dx, dy, drawW, drawH);
    }
  }

  const img = ctx.getImageData(0, 0, SHAPE_W, SHAPE_H).data;
  const n = SHAPE_W * SHAPE_H;
  const luma = new Float32Array(n);
  const alpha = new Float32Array(n);

  let transparentPx = 0;
  let visiblePx = 0;
  let borderLumaSum = 0;
  let borderCount = 0;

  for (let y = 0; y < SHAPE_H; y++) {
    const isBorderY = y < 4 || y >= SHAPE_H - 4;
    for (let x = 0; x < SHAPE_W; x++) {
      const idx = y * SHAPE_W + x;
      const p = idx * 4;
      const a = img[p + 3] / 255.0;
      const r = img[p] / 255.0;
      const g = img[p + 1] / 255.0;
      const b = img[p + 2] / 255.0;
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      alpha[idx] = a;
      luma[idx] = l;
      if (img[p + 3] < 250) transparentPx++;
      if (img[p + 3] > 28) visiblePx++;
      if (isBorderY || x < 4 || x >= SHAPE_W - 4) {
        if (img[p + 3] >= 250) {
          borderLumaSum += l;
          borderCount++;
        }
      }
    }
  }

  // Detect meaningful alpha inside the drawn image region (note: margin around image is always transparent,
  // so check interior pixels inside the drawn bounding box as well).
  let resolvedMode = mode;
  if (resolvedMode === "auto") {
    // Check whether the drawn content itself has meaningful alpha variation or transparent cutouts,
    // vs an opaque rectangular photo/bitmap sitting on a solid background.
    let drawnTotal = 0;
    let drawnSemiOrZero = 0;
    let minX = SHAPE_W, maxX = -1, minY = SHAPE_H, maxY = -1;
    for (let y = 0; y < SHAPE_H; y++) {
      for (let x = 0; x < SHAPE_W; x++) {
        if (img[(y * SHAPE_W + x) * 4 + 3] > 16) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX >= minX && maxY >= minY) {
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          drawnTotal++;
          if (img[(y * SHAPE_W + x) * 4 + 3] < 250) drawnSemiOrZero++;
        }
      }
    }
    const hasMeaningfulAlpha = drawnTotal > 16 && drawnSemiOrZero > drawnTotal * 0.03 && visiblePx > 16;
    resolvedMode = hasMeaningfulAlpha ? "alpha" : "luma";
  }

  const weights = new Float32Array(n);
  let solidThreshold = 0.30;
  let floorReliefFromWeight = false;

  if (resolvedMode === "alpha") {
    for (let i = 0; i < n; i++) {
      weights[i] = alpha[i];
    }
    solidThreshold = 0.35;
  } else if (resolvedMode === "luma") {
    // Sample drawn bounding-box corners to detect light-on-dark vs dark-on-light opaque logos.
    let bgSum = 0;
    let bgCnt = 0;
    let minX = SHAPE_W, maxX = -1, minY = SHAPE_H, maxY = -1;
    for (let y = 0; y < SHAPE_H; y++) {
      for (let x = 0; x < SHAPE_W; x++) {
        if (alpha[y * SHAPE_W + x] > 0.5) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX > minX + 4 && maxY > minY + 4) {
      for (let x = minX; x <= maxX; x++) {
        bgSum += luma[minY * SHAPE_W + x] + luma[maxY * SHAPE_W + x];
        bgCnt += 2;
      }
      for (let y = minY; y <= maxY; y++) {
        bgSum += luma[y * SHAPE_W + minX] + luma[y * SHAPE_W + maxX];
        bgCnt += 2;
      }
    }
    const bgLuma = bgCnt > 0 ? bgSum / bgCnt : (borderCount > 0 ? borderLumaSum / borderCount : 0.0);
    const invert = bgLuma > 0.52;
    for (let i = 0; i < n; i++) {
      const a = alpha[i];
      const raw = invert ? (1.0 - luma[i]) : luma[i];
      // Suppress near-background noise cleanly while keeping anti-aliased strokes smooth.
      const clean = raw > 0.06 ? clamp01((raw - 0.06) / 0.88) : 0.0;
      weights[i] = clean * a;
    }
    solidThreshold = 0.28;
  } else {
    // "edges": Sobel gradient magnitude on both luminance and alpha silhouette.
    for (let y = 1; y < SHAPE_H - 1; y++) {
      for (let x = 1; x < SHAPE_W - 1; x++) {
        const idx = y * SHAPE_W + x;
        const s00 = luma[idx - SHAPE_W - 1] * alpha[idx - SHAPE_W - 1];
        const s01 = luma[idx - SHAPE_W] * alpha[idx - SHAPE_W];
        const s02 = luma[idx - SHAPE_W + 1] * alpha[idx - SHAPE_W + 1];
        const s10 = luma[idx - 1] * alpha[idx - 1];
        const s12 = luma[idx + 1] * alpha[idx + 1];
        const s20 = luma[idx + SHAPE_W - 1] * alpha[idx + SHAPE_W - 1];
        const s21 = luma[idx + SHAPE_W] * alpha[idx + SHAPE_W];
        const s22 = luma[idx + SHAPE_W + 1] * alpha[idx + SHAPE_W + 1];
        const gx = (s02 + 2 * s12 + s22) - (s00 + 2 * s10 + s20);
        const gy = (s20 + 2 * s21 + s22) - (s00 + 2 * s01 + s02);
        const gLuma = Math.hypot(gx, gy);

        const a00 = alpha[idx - SHAPE_W - 1];
        const a01 = alpha[idx - SHAPE_W];
        const a02 = alpha[idx - SHAPE_W + 1];
        const a10 = alpha[idx - 1];
        const a12 = alpha[idx + 1];
        const a20 = alpha[idx + SHAPE_W - 1];
        const a21 = alpha[idx + SHAPE_W];
        const a22 = alpha[idx + SHAPE_W + 1];
        const agx = (a02 + 2 * a12 + a22) - (a00 + 2 * a10 + a20);
        const agy = (a20 + 2 * a21 + a22) - (a00 + 2 * a01 + a02);
        const gAlpha = Math.hypot(agx, agy);

        weights[idx] = clamp01(Math.max(gLuma, gAlpha) * 1.35);
      }
    }
    solidThreshold = 0.20;
    floorReliefFromWeight = true;
  }

  const { rowCdf, colCdf, reliefData } = buildEdtAndCdf(
    weights,
    SHAPE_W,
    SHAPE_H,
    solidThreshold,
    resolvedMode === "edges" ? 0.15 : 0.36,
    floorReliefFromWeight
  );

  // Preserve real logo RGBA colors with border RGB dilation to avoid dark seams under linear filtering.
  const tintRgba = dilateTransparentRgb(new Uint8Array(img), SHAPE_W, SHAPE_H, 2);

  return {
    width: SHAPE_W,
    height: SHAPE_H,
    rowCdf,
    colCdf,
    reliefData,
    tintRgba,
    version: nextVersion++
  };
}

// ============================================================================
// 3D Wavefront .OBJ Parser & Area-Weighted Surface Sampler (0 dependencies)
// Precomputes (dstPos.x, dstPos.y, dstDepth, roleWeight) once on load -> 0 ms/frame!
// ============================================================================

export function parseObjMesh(objText) {
  const rawVerts = [];
  const rawTris = [];
  const lines = String(objText || "").split(/\r?\n/);

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li].trim();
    if (!line || line.charCodeAt(0) === 35) continue;
    if (line.startsWith("v ")) {
      const parts = line.split(/\s+/);
      if (parts.length >= 4) {
        const x = parseFloat(parts[1]);
        const y = parseFloat(parts[2]);
        const z = parseFloat(parts[3]);
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          rawVerts.push(x, y, z);
        }
      }
    } else if (line.startsWith("f ")) {
      const parts = line.split(/\s+/).slice(1);
      const vCount = rawVerts.length / 3;
      if (parts.length < 3 || vCount < 3) continue;
      const idxList = [];
      for (let k = 0; k < parts.length; k++) {
        const tok = parts[k].split("/")[0];
        let vi = parseInt(tok, 10);
        if (!Number.isFinite(vi) || vi === 0) continue;
        vi = vi < 0 ? vCount + vi : vi - 1;
        if (vi >= 0 && vi < vCount) idxList.push(vi);
      }
      for (let k = 1; k + 1 < idxList.length; k++) {
        rawTris.push(idxList[0], idxList[k], idxList[k + 1]);
      }
    }
  }

  const vCount = rawVerts.length / 3;
  if (vCount < 3) return null;

  // Normalize mesh to centered bounding box fitting inside [-0.38, +0.38] (Y-up -> screen Y-down).
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vCount; i++) {
    const x = rawVerts[i * 3], y = rawVerts[i * 3 + 1], z = rawVerts[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const cx = 0.5 * (minX + maxX);
  const cy = 0.5 * (minY + maxY);
  const cz = 0.5 * (minZ + maxZ);
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-5);
  const scale = 0.76 / span;

  const verts = new Float32Array(vCount * 3);
  for (let i = 0; i < vCount; i++) {
    verts[i * 3 + 0] = (rawVerts[i * 3 + 0] - cx) * scale;
    verts[i * 3 + 1] = -(rawVerts[i * 3 + 1] - cy) * scale;
    verts[i * 3 + 2] = (rawVerts[i * 3 + 2] - cz) * scale;
  }

  const triCount = rawTris.length / 3;
  const tris = new Uint32Array(rawTris);
  const triCdf = new Float32Array(Math.max(1, triCount));
  let totalArea = 0;
  for (let t = 0; t < triCount; t++) {
    const i0 = tris[t * 3] * 3, i1 = tris[t * 3 + 1] * 3, i2 = tris[t * 3 + 2] * 3;
    const ax = verts[i1] - verts[i0], ay = verts[i1 + 1] - verts[i0 + 1], az = verts[i1 + 2] - verts[i0 + 2];
    const bx = verts[i2] - verts[i0], by = verts[i2 + 1] - verts[i0 + 1], bz = verts[i2 + 2] - verts[i0 + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    totalArea += 0.5 * Math.hypot(nx, ny, nz);
    triCdf[t] = totalArea;
  }
  if (totalArea > 1e-8) {
    const inv = 1 / totalArea;
    for (let t = 0; t < triCount; t++) triCdf[t] *= inv;
    triCdf[triCount - 1] = 1.0;
  }

  return {
    verts,
    vCount,
    tris,
    triCount,
    triCdf,
    version: nextVersion++
  };
}

// Built-in default 3D faceted icosahedron crystal so .obj mode looks sculptural right away!
export function buildDefaultObjMesh() {
  const phi = (1 + Math.sqrt(5)) * 0.5;
  const v = [
    [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
    [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
    [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1]
  ];
  const f = [
    [1, 12, 6], [1, 6, 2], [1, 2, 8], [1, 8, 11], [1, 11, 12],
    [2, 6, 10], [6, 12, 5], [12, 11, 3], [11, 8, 7], [8, 2, 9],
    [4, 10, 5], [4, 5, 3], [4, 3, 7], [4, 7, 9], [4, 9, 10],
    [5, 10, 6], [3, 5, 12], [7, 3, 11], [9, 7, 8], [10, 9, 2]
  ];
  const objText = [
    ...v.map(([x, y, z]) => `v ${x} ${y} ${z}`),
    ...f.map(([a, b, c]) => `f ${a} ${b} ${c}`)
  ].join("\n");
  return parseObjMesh(objText);
}

function hashF32(seed) {
  let x = seed | 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

export function sampleObjGoals(mesh, count) {
  const out = new Float32Array(count * 4);
  if (!mesh || mesh.vCount < 3) return out;
  const { verts, vCount, tris, triCount, triCdf } = mesh;
  const zScale = 2.4; // maps [-0.38, +0.38] nicely into [-0.92, +0.92] depth

  for (let i = 0; i < count; i++) {
    const rRole = hashF32(i * 17 + 3);
    const u1 = hashF32(i * 31 + 11);
    const u2 = hashF32(i * 47 + 23);
    const u3 = hashF32(i * 61 + 37);
    const base = i * 4;

    if (rRole >= 0.94) {
      // 6% macro bokeh dust hovering around the 3D bounding sphere
      const ang = u1 * Math.PI * 2;
      const rad = 0.36 + Math.pow(Math.max(u2, 1e-6), 1.4) * 0.24;
      out[base + 0] = Math.cos(ang) * rad;
      out[base + 1] = Math.sin(ang) * rad;
      out[base + 2] = (u3 - 0.5) * 1.8;
      out[base + 3] = 3.0;
      continue;
    }

    if (triCount > 0) {
      // Binary search area-weighted triangle CDF
      let lo = 0, hi = triCount - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (triCdf[mid] < u1) lo = mid + 1;
        else hi = mid;
      }
      const i0 = tris[lo * 3] * 3;
      const i1 = tris[lo * 3 + 1] * 3;
      const i2 = tris[lo * 3 + 2] * 3;

      let w0, w1, w2;
      if (rRole >= 0.82) {
        // 12% crisp edge-filament grains along triangle borders (role = 1.0)
        const edgePick = (i % 3);
        if (edgePick === 0) { w0 = u2; w1 = 1 - u2; w2 = 0; }
        else if (edgePick === 1) { w0 = 0; w1 = u2; w2 = 1 - u2; }
        else { w0 = 1 - u2; w1 = 0; w2 = u2; }
        out[base + 3] = 1.0;
      } else {
        // 82% uniform barycentric surface sampling (role = 0.0)
        const s = Math.sqrt(u2);
        w0 = 1 - s;
        w1 = s * (1 - u3);
        w2 = s * u3;
        out[base + 3] = 0.0;
      }

      const px = verts[i0] * w0 + verts[i1] * w1 + verts[i2] * w2;
      const py = verts[i0 + 1] * w0 + verts[i1 + 1] * w1 + verts[i2 + 1] * w2;
      const pz = verts[i0 + 2] * w0 + verts[i1 + 2] * w1 + verts[i2 + 2] * w2;
      out[base + 0] = px;
      out[base + 1] = py;
      out[base + 2] = Math.max(-0.98, Math.min(0.98, pz * zScale));
    } else {
      // Point-cloud fallback if .obj has vertices without faces
      const vi = Math.floor(u1 * vCount) * 3;
      out[base + 0] = verts[vi];
      out[base + 1] = verts[vi + 1];
      out[base + 2] = Math.max(-0.98, Math.min(0.98, verts[vi + 2] * zScale));
      out[base + 3] = 0.0;
    }
  }
  return out;
}
