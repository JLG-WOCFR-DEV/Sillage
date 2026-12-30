// A picture or a short film of the scene, as a file. app.js draws the scene without ghost nor highlight, then this copies the canvas at once: a WebGPU canvas empties when the browser takes its image.
import { recordingOptions } from "../studio.js";
import { withDuration } from "../webm.js";

export const LONGEST = 60, canFilm = !!(window.MediaRecorder && HTMLCanvasElement.prototype.captureStream); // seconds
const LARGE = 3840, WIDE = 2560, FPS = 60, WAKE = 4000; // most pixels along the long side: of a picture, of a film; most milliseconds for the encoder to wake up

// How many times finer than the screen a picture is drawn: a whole number, so that the smoke keeps its grid.
export const finer = canvas => Math.max(1, Math.floor(LARGE / Math.max(canvas.width, canvas.height)));

function sheet(canvas, w = canvas.width, h = canvas.height) {
  const paper = document.createElement("canvas"); paper.width = w; paper.height = h;
  const pen = paper.getContext("2d", { alpha: false });
  // The window may change its shape during a film: the film keeps its own, with black sides.
  const take = () => { const k = Math.min(w / canvas.width, h / canvas.height), x = canvas.width * k, y = canvas.height * k; if (x < w - 2 || y < h - 2) pen.clearRect(0, 0, w, h); pen.drawImage(canvas, (w - x) / 2, (h - y) / 2, x, y); };
  take(); return { paper, take };
}
export function picture(canvas) { const { paper } = sheet(canvas); return new Promise((done, fail) => paper.toBlob(blob => blob ? done(blob) : fail(Error("Image impossible à enregistrer.")), "image/png")); }

// `began()`: the film really starts. `ended(blob, seconds, extension)`: blob is null when there is nothing to keep. The film stops by itself after LONGEST seconds.
export function startFilm(canvas, began, ended) {
  // Video wants even sizes.
  const k = Math.min(1, WIDE / Math.max(canvas.width, canvas.height)), even = v => 2 * Math.round(v * k / 2), { paper, take } = sheet(canvas, even(canvas.width), even(canvas.height));
  const { mimeType, videoBitsPerSecond, extension } = recordingOptions(paper.width, paper.height, FPS), stream = paper.captureStream(FPS), chunks = [];
  const make = () => new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond }), quiet = r => { if (r.state !== "inactive") r.stop(); };
  let recorder = null, from = 0, over = false; const seconds = () => recorder ? (performance.now() - from) / 1000 : 0;
  // The encoder of the browser wakes up in about 0.6 s and loses the pictures of that time. A first recorder, thrown away, wakes it; the film starts when it answers.
  const scout = make(), late = setTimeout(begin, WAKE); scout.ondataavailable = e => { if (e.data.size) begin(); }; scout.start(50);
  function begin() {
    if (recorder || over) return; clearTimeout(late);
    recorder = make(); from = performance.now();
    recorder.onerror = e => console.warn("Établi : la vidéo s’est arrêtée.", e.error);
    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = async () => { over = true; const long = seconds(); close(); ended(chunks.length ? await withDuration(new Blob(chunks, { type: recorder.mimeType }), long) : null, long, extension); };
    recorder.start(1000); quiet(scout); began();
  }
  function close() { clearTimeout(late); quiet(scout); stream.getTracks().forEach(t => t.stop()); }
  function stop() { if (recorder) quiet(recorder); else if (!over) { over = true; close(); ended(null, 0, extension); } }
  return { take() { take(); if (seconds() >= LONGEST) stop(); }, stop, get seconds() { return seconds(); }, get waits() { return !recorder; } };
}
