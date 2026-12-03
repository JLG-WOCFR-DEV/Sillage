// Pure-JS GIF89a encoder (zero external dependencies)
// Global Median-Cut 256-color palette, 4x4 Bayer ordered dithering, full variable-width LZW.

const MAX_SAMPLES = 65536;
const LZW_MIN_CODE_SIZE = 8;
const LZW_CLEAR_CODE = 1 << LZW_MIN_CODE_SIZE; // 256
const LZW_EOI_CODE = LZW_CLEAR_CODE + 1;       // 257
const LZW_MAX_CODE = 4096;
const HTABLE_SIZE = 8192;
const HTABLE_MASK = HTABLE_SIZE - 1;

// Centered 4x4 Bayer ordered dithering offsets (spread = 24, range [-11, +11]).
// Purely spatial => zero temporal flicker across animation frames.
const BAYER_OFFSET = new Int8Array([
  -11,   1,  -8,   4,
    7,  -5,  10,  -2,
   -7,   5, -10,   2,
   11,  -1,   8,  -4,
]);

class ByteWriter {
  constructor(initialCapacity) {
    this.buf = new Uint8Array(Math.max(4096, initialCapacity | 0));
    this.pos = 0;
  }

  ensure(extra) {
    const needed = this.pos + extra;
    if (needed <= this.buf.length) return;
    let cap = this.buf.length;
    while (cap < needed) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
  }

  writeByte(b) {
    if (this.pos >= this.buf.length) this.ensure(1);
    this.buf[this.pos++] = b & 0xFF;
  }

  writeU16(v) {
    this.ensure(2);
    this.buf[this.pos++] = v & 0xFF;
    this.buf[this.pos++] = (v >>> 8) & 0xFF;
  }

  writeBytes(src, len = src.length) {
    this.ensure(len);
    this.buf.set(len === src.length ? src : src.subarray(0, len), this.pos);
    this.pos += len;
  }

  writeAscii(str) {
    const len = str.length;
    this.ensure(len);
    for (let i = 0; i < len; i++) {
      this.buf[this.pos++] = str.charCodeAt(i) & 0xFF;
    }
  }

  toUint8Array() {
    return this.buf.slice(0, this.pos);
  }
}

function getFrameRgba(frame, expectedBytes, index) {
  const data =
    frame instanceof Uint8Array || frame instanceof Uint8ClampedArray
      ? frame
      : frame && (frame.data instanceof Uint8Array || frame.data instanceof Uint8ClampedArray)
        ? frame.data
        : null;
  if (!data) {
    throw new TypeError(`encodeGif: frame ${index} must be a Uint8Array, Uint8ClampedArray, or ImageData`);
  }
  if (data.length < expectedBytes) {
    throw new RangeError(
      `encodeGif: frame ${index} has ${data.length} bytes, expected at least ${expectedBytes}`,
    );
  }
  return data;
}

function samplePixelsAcrossFrames(rgbaFrames, pixelCount) {
  const frameCount = rgbaFrames.length;
  const totalPixels = frameCount * pixelCount;
  const step = Math.max(1, Math.floor(totalPixels / MAX_SAMPLES));
  const capacity = Math.min(totalPixels, Math.ceil(totalPixels / step) + frameCount);
  const samples = new Uint32Array(capacity);
  let count = 0;

  for (let f = 0; f < frameCount; f++) {
    const data = rgbaFrames[f];
    const startOffset = step > 1 ? (f * 17) % step : 0;
    for (let px = startOffset; px < pixelCount && count < capacity; px += step) {
      const p = px << 2;
      samples[count++] = (data[p] << 16) | (data[p + 1] << 8) | data[p + 2];
    }
  }

  return count === samples.length ? samples : samples.subarray(0, count);
}

function makeBox(samples, start, end) {
  let rMin = 255, rMax = 0;
  let gMin = 255, gMax = 0;
  let bMin = 255, bMax = 0;

  for (let i = start; i < end; i++) {
    const c = samples[i];
    const r = (c >>> 16) & 0xFF;
    const g = (c >>> 8) & 0xFF;
    const b = c & 0xFF;
    if (r < rMin) rMin = r;
    if (r > rMax) rMax = r;
    if (g < gMin) gMin = g;
    if (g > gMax) gMax = g;
    if (b < bMin) bMin = b;
    if (b > bMax) bMax = b;
  }

  const rRange = rMax - rMin;
  const gRange = gMax - gMin;
  const bRange = bMax - bMin;
  let axis = 0;
  let maxRange = rRange;
  if (gRange > maxRange) {
    axis = 1;
    maxRange = gRange;
  }
  if (bRange > maxRange) {
    axis = 2;
    maxRange = bRange;
  }

  return {
    start,
    end,
    axis,
    maxRange,
    count: end - start,
  };
}

// Build a temporally stable Global Color Table (up to 256 RGB entries) using Median-Cut.
function buildGlobalPalette(rgbaFrames, pixelCount) {
  const samples = samplePixelsAcrossFrames(rgbaFrames, pixelCount);
  const palette = new Uint8Array(256 * 3);
  if (samples.length === 0) {
    return { palette, count: 1 };
  }

  const scratch = new Uint32Array(samples.length);
  const hist = new Int32Array(256);
  const boxes = [makeBox(samples, 0, samples.length)];

  while (boxes.length < 256) {
    // First half prioritizes population-weighted range (smooth gradients);
    // second half prioritizes pure range (vivid minority highlights).
    const usePopWeight = boxes.length < 128;
    let bestIdx = -1;
    let bestScore = 0;

    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.count < 2 || box.maxRange === 0) continue;
      const score = usePopWeight ? box.maxRange * Math.sqrt(box.count) : box.maxRange;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) break;

    const box = boxes[bestIdx];
    const { start, end, axis } = box;
    const shift = axis === 0 ? 16 : axis === 1 ? 8 : 0;

    // O(N) 256-bucket counting sort along the box's widest channel.
    hist.fill(0);
    for (let i = start; i < end; i++) {
      hist[(samples[i] >>> shift) & 0xFF]++;
    }

    let acc = start;
    for (let v = 0; v < 256; v++) {
      const c = hist[v];
      hist[v] = acc;
      acc += c;
    }

    for (let i = start; i < end; i++) {
      const col = samples[i];
      const bucket = (col >>> shift) & 0xFF;
      scratch[hist[bucket]++] = col;
    }

    for (let i = start; i < end; i++) {
      samples[i] = scratch[i];
    }

    // Split at the median, nudging if identical channel values straddle the midpoint.
    let mid = (start + end) >>> 1;
    const midVal = (samples[mid] >>> shift) & 0xFF;
    const leftVal = (samples[start] >>> shift) & 0xFF;
    if (midVal === leftVal) {
      while (mid < end - 1 && ((samples[mid] >>> shift) & 0xFF) === midVal) mid++;
    } else {
      while (mid > start + 1 && ((samples[mid - 1] >>> shift) & 0xFF) === midVal) mid--;
    }

    if (mid <= start || mid >= end) {
      box.maxRange = 0;
      continue;
    }

    boxes[bestIdx] = makeBox(samples, start, mid);
    boxes.push(makeBox(samples, mid, end));
  }

  const paletteCount = boxes.length;
  for (let i = 0; i < paletteCount; i++) {
    const { start, end, count } = boxes[i];
    let rSum = 0, gSum = 0, bSum = 0;
    for (let j = start; j < end; j++) {
      const c = samples[j];
      rSum += (c >>> 16) & 0xFF;
      gSum += (c >>> 8) & 0xFF;
      bSum += c & 0xFF;
    }
    const base = i * 3;
    palette[base] = Math.round(rSum / count);
    palette[base + 1] = Math.round(gSum / count);
    palette[base + 2] = Math.round(bSum / count);
  }

  return { palette, count: paletteCount };
}

function findNearestColor(palette, paletteCount, r, g, b) {
  let bestIdx = 0;
  let bestDist = 0x7FFFFFFF;
  for (let i = 0, p = 0; i < paletteCount; i++, p += 3) {
    const dr = r - palette[p];
    const dg = g - palette[p + 1];
    const db = b - palette[p + 2];
    const dist = (dr * dr << 1) + (dg * dg << 2) + db * db * 3;
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
      if (dist === 0) break;
    }
  }
  return bestIdx;
}

function ditherAndQuantizeFrame(rgba, width, height, palette, paletteCount, lookupCache, outIndices) {
  let px = 0;
  let p = 0;
  for (let y = 0; y < height; y++) {
    const rowOff = (y & 3) << 2;
    for (let x = 0; x < width; x++, px++, p += 4) {
      const d = BAYER_OFFSET[rowOff | (x & 3)];
      let r = rgba[p] + d;
      let g = rgba[p + 1] + d;
      let b = rgba[p + 2] + d;
      if (r < 0) r = 0; else if (r > 255) r = 255;
      if (g < 0) g = 0; else if (g > 255) g = 255;
      if (b < 0) b = 0; else if (b > 255) b = 255;

      const key = ((r & 0xF8) << 7) | ((g & 0xF8) << 2) | (b >>> 3);
      let idx = lookupCache[key];
      if (idx === -1) {
        const rq = (r & 0xF8) | (r >>> 5);
        const gq = (g & 0xF8) | (g >>> 5);
        const bq = (b & 0xF8) | (b >>> 5);
        idx = findNearestColor(palette, paletteCount, rq, gq, bq);
        lookupCache[key] = idx;
      }
      outIndices[px] = idx;
    }
  }
}

function encodeLzw(indices, out, hKeys, hVals, subBlock) {
  out.writeByte(LZW_MIN_CODE_SIZE);

  let codeSize = LZW_MIN_CODE_SIZE + 1;
  let nextCode = LZW_EOI_CODE + 1;
  let bitBuf = 0;
  let bitCount = 0;
  let subLen = 0;

  const emit = (code) => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      subBlock[subLen++] = bitBuf & 0xFF;
      bitBuf >>>= 8;
      bitCount -= 8;
      if (subLen === 255) {
        out.writeByte(255);
        out.writeBytes(subBlock, 255);
        subLen = 0;
      }
    }
  };

  hKeys.fill(-1);
  emit(LZW_CLEAR_CODE);

  const len = indices.length;
  if (len > 0) {
    let prefix = indices[0];
    for (let i = 1; i < len; i++) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      let h = (Math.imul(key, 0x9E3779B1) >>> 19) & HTABLE_MASK;
      let found = -1;

      while (true) {
        const existing = hKeys[h];
        if (existing === key) {
          found = hVals[h];
          break;
        }
        if (existing === -1) break;
        h = (h + 1) & HTABLE_MASK;
      }

      if (found !== -1) {
        prefix = found;
      } else {
        emit(prefix);
        if (nextCode < LZW_MAX_CODE) {
          hKeys[h] = key;
          hVals[h] = nextCode;
          if (nextCode === (1 << codeSize)) {
            codeSize++;
          }
          nextCode++;
        } else {
          emit(LZW_CLEAR_CODE);
          hKeys.fill(-1);
          codeSize = LZW_MIN_CODE_SIZE + 1;
          nextCode = LZW_EOI_CODE + 1;
        }
        prefix = k;
      }
    }
    emit(prefix);
  }

  emit(LZW_EOI_CODE);

  if (bitCount > 0) {
    subBlock[subLen++] = bitBuf & 0xFF;
  }
  if (subLen > 0) {
    out.writeByte(subLen);
    out.writeBytes(subBlock, subLen);
  }
  out.writeByte(0x00); // Block Terminator
}

/**
 * Encode a sequence of RGBA frames into a binary GIF89a Uint8Array.
 *
 * @param {object} options
 * @param {number} options.width - Frame width in pixels (1..65535)
 * @param {number} options.height - Frame height in pixels (1..65535)
 * @param {Array<Uint8ClampedArray|Uint8Array|ImageData>} options.frames - RGBA frames
 * @param {number|number[]} [options.delayCs=4] - Frame delay in centiseconds (4 = 25 fps)
 * @param {number} [options.loop=0] - NETSCAPE2.0 loop count (0 = infinite)
 * @returns {Uint8Array}
 */
export function encodeGif({ width, height, frames, delayCs = 4, loop = 0 }) {
  const w = width | 0;
  const h = height | 0;
  if (w <= 0 || h <= 0 || w > 0xFFFF || h > 0xFFFF) {
    throw new RangeError(`encodeGif: invalid dimensions ${width}x${height}`);
  }
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new TypeError("encodeGif: frames must be a non-empty array");
  }

  const pixelCount = w * h;
  const expectedBytes = pixelCount * 4;
  const rgbaFrames = new Array(frames.length);
  for (let i = 0; i < frames.length; i++) {
    rgbaFrames[i] = getFrameRgba(frames[i], expectedBytes, i);
  }

  const { palette, count: paletteCount } = buildGlobalPalette(rgbaFrames, pixelCount);
  const out = new ByteWriter(1024 + frames.length * Math.max(256, pixelCount >> 1));

  // Header + Logical Screen Descriptor
  out.writeAscii("GIF89a");
  out.writeU16(w);
  out.writeU16(h);
  out.writeByte(0xF7); // GCT flag=1, color res=7 (8-bit), sort=0, GCT size=7 (256 colors)
  out.writeByte(0x00); // Background color index
  out.writeByte(0x00); // Pixel aspect ratio

  // Global Color Table (256 * 3 = 768 bytes)
  out.writeBytes(palette, 768);

  // NETSCAPE2.0 Application Extension (looping)
  if (loop !== null && loop !== false && loop >= 0) {
    const loopCount = Math.min(0xFFFF, Math.max(0, loop | 0));
    out.writeByte(0x21);
    out.writeByte(0xFF);
    out.writeByte(0x0B);
    out.writeAscii("NETSCAPE2.0");
    out.writeByte(0x03);
    out.writeByte(0x01);
    out.writeU16(loopCount);
    out.writeByte(0x00);
  }

  // Reusable per-encode scratch buffers
  const lookupCache = new Int16Array(32768);
  lookupCache.fill(-1);
  const indexed = new Uint8Array(pixelCount);
  const hKeys = new Int32Array(HTABLE_SIZE);
  const hVals = new Int16Array(HTABLE_SIZE);
  const subBlock = new Uint8Array(255);

  const isDelayArray = Array.isArray(delayCs);
  for (let f = 0; f < rgbaFrames.length; f++) {
    const rawDelay = isDelayArray ? delayCs[f] ?? 4 : delayCs;
    const frameDelay = Math.min(0xFFFF, Math.max(0, Math.round(rawDelay)));

    ditherAndQuantizeFrame(rgbaFrames[f], w, h, palette, paletteCount, lookupCache, indexed);

    // Graphic Control Extension
    out.writeByte(0x21);
    out.writeByte(0xF9);
    out.writeByte(0x04);
    out.writeByte(0x04); // Disposal method 1 (do not dispose), no transparency
    out.writeU16(frameDelay);
    out.writeByte(0x00); // Transparent color index
    out.writeByte(0x00); // Block terminator

    // Image Descriptor
    out.writeByte(0x2C);
    out.writeU16(0);
    out.writeU16(0);
    out.writeU16(w);
    out.writeU16(h);
    out.writeByte(0x00); // No LCT, not interlaced

    // LZW Image Data
    encodeLzw(indexed, out, hKeys, hVals, subBlock);
  }

  // GIF Trailer
  out.writeByte(0x3B);
  return out.toUint8Array();
}
