// Seamless Loop Video (MP4/WebM) & GIF89a Exporter.
// Uses deterministic fixed-timestep stepping plus cosine ease-in-out cross-fade
// of the tail into lead-in frames for a mathematically jump-free loop.

import { encodeGif } from "./gif-encoder.js";
import { gifFrameDelaysCs } from "./contracts.js";
import { muxMp4 } from "./mp4.js";
import { recordingOptions } from "./studio.js";
import { withDuration } from "./webm.js";

const GIF_DEFAULT_WIDTH = 480;
const GIF_DEFAULT_HEIGHT = 300;
const GIF_MAX_WIDTH = 640;
const GIF_MAX_HEIGHT = 400;
const MAX_FADE_FRAMES = 45;

function abortError() {
  if (typeof DOMException !== "undefined") {
    return new DOMException("Export de boucle annulé", "AbortError");
  }
  const err = new Error("Export de boucle annulé");
  err.name = "AbortError";
  return err;
}

function checkAborted(signal) {
  if (signal?.aborted) throw abortError();
}

function nextYield() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function sleepMs(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function toEven(n) {
  return Math.max(2, Math.round(n) & ~1);
}

function resolveOutputSize(canvas, format, width, height) {
  const srcW = Math.max(2, canvas?.width || 640);
  const srcH = Math.max(2, canvas?.height || 400);
  const aspect = srcW / srcH;

  if (format === "gif") {
    let targetW;
    let targetH;
    if (width && height) {
      targetW = width;
      targetH = height;
    } else if (width) {
      targetW = width;
      targetH = width / aspect;
    } else if (height) {
      targetH = height;
      targetW = height * aspect;
    } else {
      // Fit within default 480x300 while preserving source aspect ratio.
      const scale = Math.min(GIF_DEFAULT_WIDTH / srcW, GIF_DEFAULT_HEIGHT / srcH, 1);
      targetW = srcW * scale;
      targetH = srcH * scale;
    }
    // Enforce hard 640x400 cap for GIF memory and file size safety.
    const capScale = Math.min(GIF_MAX_WIDTH / targetW, GIF_MAX_HEIGHT / targetH, 1);
    return {
      width: toEven(targetW * capScale),
      height: toEven(targetH * capScale)
    };
  }

  let targetW = width;
  let targetH = height;
  if (targetW && !targetH) targetH = targetW / aspect;
  else if (!targetW && targetH) targetW = targetH * aspect;
  else if (!targetW && !targetH) {
    targetW = srcW;
    targetH = srcH;
  }
  return {
    width: toEven(targetW),
    height: toEven(targetH)
  };
}

function cosineEase(t) {
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

function makeFilename(ext, durationSec, fps) {
  const sec = Math.round(durationSec * 10) / 10;
  return `sillage-loop-${sec}s-${Math.round(fps)}fps.${ext}`;
}

function blendRgbaFrames(tail, head, alpha) {
  const out = new Uint8ClampedArray(tail.length);
  const wHead = Math.round(alpha * 256);
  const wTail = 256 - wHead;
  for (let i = 0; i < tail.length; i += 4) {
    out[i] = (tail[i] * wTail + head[i] * wHead + 128) >> 8;
    out[i + 1] = (tail[i + 1] * wTail + head[i + 1] * wHead + 128) >> 8;
    out[i + 2] = (tail[i + 2] * wTail + head[i + 2] * wHead + 128) >> 8;
    out[i + 3] = 255;
  }
  return out;
}

function createWorkCanvas(width, height) {
  const surface = document.createElement("canvas");
  surface.width = width;
  surface.height = height;
  return surface;
}

/**
 * Export a mathematically seamless loop as MP4/WebM video or animated GIF89a.
 *
 * @param {object} options
 * @param {HTMLCanvasElement} options.canvas - Source simulation canvas
 * @param {(dt: number) => (void|Promise<void>)} options.stepFrame - Advances simulation by fixed dt and renders to canvas
 * @param {number} [options.durationSec=6] - Loop duration in seconds
 * @param {number} [options.fps=30] - Output frame rate
 * @param {"video"|"gif"} [options.format="video"] - Export format
 * @param {number} [options.width] - Optional output width
 * @param {number} [options.height] - Optional output height
 * @param {(fraction: number, phaseLabel: string) => void} [options.onProgress] - Progress callback (0..1)
 * @param {AbortSignal} [options.signal] - Optional cancellation signal
 * @returns {Promise<{ blob: Blob, ext: string, filename: string }>}
 */
export async function exportSeamlessLoop({
  canvas,
  stepFrame,
  durationSec = 6,
  fps = 30,
  format = "video",
  width,
  height,
  onProgress,
  signal
}) {
  if (!canvas) throw new TypeError("exportSeamlessLoop: canvas is required");
  if (typeof stepFrame !== "function") throw new TypeError("exportSeamlessLoop: stepFrame must be a function");
  if (format !== "video" && format !== "gif") {
    throw new RangeError(`exportSeamlessLoop: unsupported format "${format}"`);
  }

  checkAborted(signal);

  const safeFps = Math.max(1, Math.min(120, Number(fps) || 30));
  const safeDuration = Math.max(0.5, Number(durationSec) || 6);
  const dt = 1 / safeFps;

  const nTotal = Math.max(2, Math.round(safeDuration * safeFps));
  const nFade = Math.max(1, Math.min(MAX_FADE_FRAMES, Math.round(safeFps * 1.2), Math.floor(nTotal / 2)));
  const nBody = nTotal - nFade;

  const outSize = resolveOutputSize(canvas, format, width, height);
  const report = (fraction, phase) => {
    onProgress?.(Math.max(0, Math.min(1, fraction)), phase);
  };

  if (format === "gif") {
    return exportGifLoop({
      canvas,
      stepFrame,
      dt,
      fps: safeFps,
      durationSec: safeDuration,
      nTotal,
      nFade,
      nBody,
      width: outSize.width,
      height: outSize.height,
      report,
      signal
    });
  }

  return exportVideoLoop({
    canvas,
    stepFrame,
    dt,
    fps: safeFps,
    durationSec: safeDuration,
    nTotal,
    nFade,
    nBody,
    width: outSize.width,
    height: outSize.height,
    report,
    signal
  });
}

async function exportGifLoop({
  canvas,
  stepFrame,
  dt,
  fps,
  durationSec,
  nTotal,
  nFade,
  nBody,
  width,
  height,
  report,
  signal
}) {
  const workCanvas = createWorkCanvas(width, height);
  const ctx = workCanvas.getContext("2d", { willReadFrequently: true });
  const headFrames = [];
  const gifFrames = [];
  const totalSimFrames = nFade + nTotal;

  try {
    report(0, "Amorçage");

    // 1. Lead-in frames (stored for tail cross-fade).
    for (let i = 0; i < nFade; i++) {
      checkAborted(signal);
      await stepFrame(dt);
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(canvas, 0, 0, width, height);
      headFrames.push(ctx.getImageData(0, 0, width, height).data);
      report(((i + 1) / totalSimFrames) * 0.72, "Amorçage");
      if ((i & 3) === 3) await nextYield();
    }

    // 2. Main body frames.
    for (let i = 0; i < nBody; i++) {
      checkAborted(signal);
      await stepFrame(dt);
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(canvas, 0, 0, width, height);
      gifFrames.push(ctx.getImageData(0, 0, width, height).data);
      report(((nFade + i + 1) / totalSimFrames) * 0.72, "Capture");
      if ((i & 3) === 3) await nextYield();
    }

    // 3. Tail frames smoothly cross-faded into lead-in frames with cosine ease-in-out.
    for (let k = 0; k < nFade; k++) {
      checkAborted(signal);
      await stepFrame(dt);
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(canvas, 0, 0, width, height);
      const tailData = ctx.getImageData(0, 0, width, height).data;
      const alpha = cosineEase((k + 1) / nFade);
      gifFrames.push(blendRgbaFrames(tailData, headFrames[k], alpha));
      headFrames[k] = null; // Release lead-in buffer immediately after use.
      report(((nFade + nBody + k + 1) / totalSimFrames) * 0.72, "Fondu de boucle");
      if ((k & 3) === 3) await nextYield();
    }

    headFrames.length = 0;
    checkAborted(signal);

    // 4. Encode GIF89a (yield once first so UI progress updates).
    report(0.76, "Encodage GIF");
    await nextYield();
    checkAborted(signal);

    const delayCs = gifFrameDelaysCs(gifFrames.length, fps);
    const bytes = encodeGif({
      width,
      height,
      frames: gifFrames,
      delayCs,
      loop: 0
    });

    checkAborted(signal);
    const blob = new Blob([bytes], { type: "image/gif" });
    report(1, "Terminé");
    return {
      blob,
      ext: "gif",
      filename: makeFilename("gif", durationSec, fps)
    };
  } finally {
    headFrames.length = 0;
    gifFrames.length = 0;
    workCanvas.width = 0;
    workCanvas.height = 0;
  }
}

// Where the pictures of a loop go: add(canvas) takes the next one, finish() gives the file, close() lets go.
// Exact path: every picture carries its own date, so the count, the duration and the pace do not depend
// on how fast this computer draws. Null when the browser has no H.264 encoder for this size.
async function encoderSink({ width, height, fps, bitrate, signal }) {
  if (typeof VideoEncoder === "undefined") return null;
  let config = null;
  for (const codec of ["avc1.640033", "avc1.640034", "avc1.4d0033", "avc1.42e033"]) {
    const wanted = { codec, width, height, framerate: fps, bitrate, avc: { format: "avc" } };
    if ((await VideoEncoder.isConfigSupported(wanted).catch(() => null))?.supported) { config = wanted; break; }
  }
  if (!config) return null;
  const samples = [];
  let failure = null, decoder = null, count = 0, last = -1;
  const encoder = new VideoEncoder({
    output(chunk, meta) {
      decoder ??= meta?.decoderConfig ?? null;
      if (chunk.timestamp <= last) failure ??= new Error("images dans le désordre");
      last = chunk.timestamp;
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data, key: chunk.type === "key" });
    },
    error(err) { failure ??= err; }
  });
  encoder.configure(config);
  return {
    async add(canvas) {
      if (failure) throw failure;
      const frame = new VideoFrame(canvas, { timestamp: Math.round(count * 1e6 / fps), duration: Math.round(1e6 / fps) });
      encoder.encode(frame, { keyFrame: count % Math.round(fps) === 0 });
      frame.close();
      count++;
      do { await nextYield(); checkAborted(signal); } while (encoder.encodeQueueSize > 4 && !failure);
    },
    async finish() {
      await encoder.flush();
      if (failure) throw failure;
      if (samples.length !== count || !decoder?.description) throw new Error("encodage incomplet");
      const d = decoder.description, avcC = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d);
      return { blob: muxMp4({ width, height, fps, avcC, samples, colour: decoder.colorSpace }), ext: "mp4" };
    },
    close() { if (encoder.state !== "closed") encoder.close(); }
  };
}

// Fallback: the browser films the canvas in real time, and dates the pictures with the clock on the wall.
function recorderSink({ width, height, fps, signal }) {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("MediaRecorder est indisponible dans ce navigateur.");
  }
  const opts = recordingOptions(width, height, fps, 1);
  const frameIntervalMs = 1000 / fps, chunks = [];
  let count = 0, stream = null, recorder = null, track = null, manual = false, stopped = null, nextEmitTime = 0;
  function start(canvas) {
    if (typeof canvas.captureStream !== "function") {
      throw new Error("canvas.captureStream est indisponible dans ce navigateur.");
    }
    stream = canvas.captureStream(0);
    track = stream.getVideoTracks()[0];
    manual = typeof track?.requestFrame === "function";
    if (!manual) {
      stream.getTracks().forEach((t) => t.stop());
      stream = canvas.captureStream(fps);
    }
    recorder = new MediaRecorder(stream, { ...(opts.mimeType ? { mimeType: opts.mimeType } : {}), videoBitsPerSecond: opts.videoBitsPerSecond });
    stopped = new Promise((resolve, reject) => {
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunks.push(event.data);
      };
      recorder.onerror = (event) => {
        reject(event.error || new Error("Erreur MediaRecorder pendant l’export de boucle."));
      };
      recorder.onstop = () => resolve();
    });
    recorder.start(250);
    nextEmitTime = performance.now();
  }
  return {
    async add(canvas) {
      if (!recorder) start(canvas);
      count++;
      if (manual) track.requestFrame();
      nextEmitTime += frameIntervalMs;
      const wait = nextEmitTime - performance.now();
      if (wait > 1) {
        await sleepMs(wait, signal);
      } else {
        // Keep UI responsive without drifting behind schedule.
        if (wait < -frameIntervalMs * 2) nextEmitTime = performance.now();
        await nextYield();
      }
    },
    async finish() {
      if (recorder.state === "recording") recorder.stop();
      await stopped;
      const type = recorder.mimeType || opts.mimeType || "video/webm";
      return { blob: await withDuration(new Blob(chunks, { type }), count / fps), ext: type.includes("mp4") ? "mp4" : "webm" };
    },
    close() {
      if (recorder && recorder.state !== "inactive") {
        try { recorder.stop(); } catch {}
      }
      stream?.getTracks().forEach((t) => t.stop());
    }
  };
}

async function exportVideoLoop(options) {
  const { width, height, fps, signal } = options;
  const exact = await encoderSink({ width, height, fps, signal, bitrate: recordingOptions(width, height, fps, 1).videoBitsPerSecond });
  if (exact) {
    try {
      return await writeVideoLoop(options, exact);
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      console.warn("Encodage daté impossible, la boucle est filmée en direct :", err);
    }
  }
  return writeVideoLoop(options, recorderSink({ width, height, fps, signal }));
}

async function writeVideoLoop({ canvas, stepFrame, dt, fps, durationSec, nTotal, nFade, nBody, width, height, report, signal }, sink) {
  const outCanvas = createWorkCanvas(width, height);
  const outCtx = outCanvas.getContext("2d");
  const headBitmaps = [];
  const totalSimFrames = nFade + nTotal;
  const draw = async () => {
    checkAborted(signal);
    await stepFrame(dt);
    outCtx.globalAlpha = 1;
    outCtx.clearRect(0, 0, width, height);
    outCtx.drawImage(canvas, 0, 0, width, height);
  };

  try {
    report(0, "Amorçage");

    // 1. Lead-in frames, kept as ImageBitmaps (bounded to <= 45 frames).
    for (let i = 0; i < nFade; i++) {
      await draw();
      headBitmaps.push(await createImageBitmap(outCanvas));
      report(((i + 1) / totalSimFrames) * 0.92, "Amorçage");
      if ((i & 3) === 3) await nextYield();
    }

    // 2. Body frames, as they are.
    for (let i = 0; i < nBody; i++) {
      await draw();
      await sink.add(outCanvas);
      report(((nFade + i + 1) / totalSimFrames) * 0.92, "Enregistrement");
    }

    // 3. Tail frames cross-faded smoothly into the lead-in frames.
    for (let k = 0; k < nFade; k++) {
      await draw();
      outCtx.globalAlpha = cosineEase((k + 1) / nFade);
      outCtx.drawImage(headBitmaps[k], 0, 0, width, height);
      headBitmaps[k].close();
      headBitmaps[k] = null;
      await sink.add(outCanvas);
      report(((nFade + nBody + k + 1) / totalSimFrames) * 0.92, "Fondu de boucle");
    }

    report(0.95, "Finalisation");
    const { blob, ext } = await sink.finish();
    checkAborted(signal);
    report(1, "Terminé");
    return { blob, ext, filename: makeFilename(ext, durationSec, fps) };
  } finally {
    for (const bitmap of headBitmaps) bitmap?.close();
    sink.close();
    outCanvas.width = 0;
    outCanvas.height = 0;
  }
}
