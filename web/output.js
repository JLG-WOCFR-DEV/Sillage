// Clean zero-UI fullscreen output for Dual-Screen, Projector, and OBS Browser Source.
// Supports two automatic modes:
//   1. Direct Stream mode (default when opened via window.open from Sillage):
//      Zero extra GPU cost; displays window.opener.__sillageOutputStream in <video>.
//   2. Standalone Sync / OBS mode (?mode=sync, or automatic fallback without opener):
//      Instantiates makeSolver on <canvas> and syncs state/gestures via BroadcastChannel.

import { makeSolver, qualityProfiles } from "./solver.js";
import { domainView } from "./contracts.js";
import { drawOrb } from "./orb.js";
import { hasRelay, openRelay } from "./relay.js";

const CHANNEL_NAME = "sillage-output-v1";
const HINT_HIDE_MS = 2500;
const CURSOR_HIDE_MS = 2000;

const params = new URLSearchParams(location.search);
const requestedMode = (params.get("mode") || "").toLowerCase();
const forceTransparent = params.get("transparent") === "1";
const hideHudForever = params.get("hud") === "0";
const initialFit = params.get("fit") === "cover" ? "cover" : "contain";

if (forceTransparent) {
  document.documentElement.classList.add("transparent");
}

const video = document.getElementById("streamVideo");
const canvas = document.getElementById("syncCanvas");
const hintEl = document.getElementById("hint");

let fitMode = initialFit;
let hintTimer = 0;
let cursorTimer = 0;
let activeMode = "sync";

function applyFit() {
  if (!video) return;
  video.classList.toggle("fit-cover", fitMode === "cover");
}
applyFit();

if (hideHudForever) hintEl.hidden = true;

function hideHint() {
  if (!hintEl) return;
  clearTimeout(hintTimer);
  hintTimer = 0;
  hintEl.classList.add("faded");
}

function showHint(text, { sticky = false, error = false } = {}) {
  if (!hintEl || (hideHudForever && !error)) return;
  hintEl.hidden = false;
  hintEl.textContent = text;
  hintEl.classList.toggle("error", error);
  hintEl.classList.remove("faded");
  clearTimeout(hintTimer);
  if (!sticky) {
    hintTimer = setTimeout(hideHint, HINT_HIDE_MS);
  }
}

function resetCursorTimer() {
  document.body.classList.remove("cursor-hidden");
  clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => {
    document.body.classList.add("cursor-hidden");
  }, CURSOR_HIDE_MS);
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await document.documentElement.requestFullscreen();
    }
  } catch {
    // Ignore fullscreen rejections (e.g. headless OBS or disallowed iframe).
  }
}

function toggleFit() {
  fitMode = fitMode === "contain" ? "cover" : "contain";
  applyFit();
  showHint(`Cadrage : ${fitMode === "cover" ? "Remplir (cover)" : "Ajuster (contain)"} · O pour basculer`);
}

// Global stage interactions: double-click / F for fullscreen, O for fit, Esc hides hint.
window.addEventListener("dblclick", () => { toggleFullscreen(); });
window.addEventListener("keydown", (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const key = event.key;
  if (key === "f" || key === "F") {
    event.preventDefault();
    toggleFullscreen();
  } else if (key === "o" || key === "O") {
    event.preventDefault();
    toggleFit();
  } else if (key === "Escape") {
    hideHint();
  }
});

window.addEventListener("mousemove", resetCursorTimer, { passive: true });
window.addEventListener("pointerdown", resetCursorTimer, { passive: true });
document.addEventListener("mouseleave", hideHint);
resetCursorTimer();

// The OBS link may be open in another browser than the studio: it goes through the local server.
const farAway = requestedMode === "sync" && hasRelay;
let channel = !farAway && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL_NAME) : null;
let relay = null;

function postChannel(message) {
  relay?.post(message);
  try {
    channel?.postMessage(message);
  } catch {
    // Channel may already be closed.
  }
}

// The stream belongs to the window that opened this one, where MediaStream is another class: instanceof says no.
const isStream = value => typeof value?.getVideoTracks === "function";

function readOpenerStream() {
  try {
    const stream = window.opener && !window.opener.closed ? window.opener.__sillageOutputStream : null;
    return isStream(stream) ? stream : null;
  } catch {
    return null;
  }
}

function hasUsableOpener() {
  try {
    return Boolean(window.opener && !window.opener.closed);
  } catch {
    return false;
  }
}

// The ball of "Bille d'encre" is not part of the fluid's image: it is painted over it here.
const ballCanvas = document.getElementById("ball");
let ballSize = "";
// x, y: centre, d: diameter, in pixels of this page; k: how much larger than in the studio.
function placeBall(x, y, d, k) {
  const ratio = window.devicePixelRatio || 1, side = d + 80 * k, wanted = [d, k, ratio].map(n => n.toFixed(3)).join();
  if (wanted !== ballSize) {
    ballSize = wanted;
    ballCanvas.width = ballCanvas.height = Math.ceil(side * ratio);
    ballCanvas.style.width = ballCanvas.style.height = ballCanvas.width / ratio + "px";
    drawOrb(ballCanvas.getContext("2d"), side / 2 * ratio, side / 2 * ratio, d * ratio, k * ratio);
  }
  ballCanvas.style.transform = `translate(${x - side / 2}px,${y - side / 2}px)`;
  ballCanvas.hidden = false;
}

// ---------------------------------------------------------------------------
// Mode 1: Direct Stream mode (zero extra GPU cost)
// ---------------------------------------------------------------------------
function startStreamMode() {
  activeMode = "stream";
  canvas.hidden = true;
  video.hidden = false;

  let attachedStream = null;
  let pollTimer = 0;

  function attachStream(stream) {
    if (!isStream(stream) || stream === attachedStream) return false;
    attachedStream = stream;
    clearInterval(pollTimer);
    pollTimer = 0;

    video.srcObject = stream;
    video.play().catch(() => {});

    for (const track of stream.getVideoTracks()) {
      track.addEventListener("ended", () => {
        if (attachedStream === stream) {
          showHint("Flux interrompu · en attente de la fenêtre principale…", { sticky: true });
        }
      }, { once: true });
    }

    showHint("Flux direct · Double-clic ou F : plein écran · O : cadrage");
    return true;
  }

  // Allow the parent window to push a MediaStream directly at any time.
  window.__attachSillageStream = attachStream;

  if (!attachStream(readOpenerStream())) {
    showHint("Connexion au flux principal…");
    postChannel({ type: "ready", mode: "stream" });

    let attempts = 0;
    pollTimer = setInterval(() => {
      attempts++;
      const stream = readOpenerStream();
      if (stream && attachStream(stream)) return;
      if (!hasUsableOpener() || attempts >= 30) {
        clearInterval(pollTimer);
        pollTimer = 0;
        if (!attachedStream) {
          // Automatic fallback to Sync mode if the opener never supplied a stream.
          startSyncMode();
        }
      }
    }, 100);
  } else {
    postChannel({ type: "ready", mode: "stream" });
  }

  // The stream runs a few milliseconds behind the messages: no need to wait for its images.
  let ball = null;
  function showBall() {
    if (activeMode !== "stream") return;
    if (!ball || !video.videoWidth) { ballCanvas.hidden = true; return; }
    const fit = fitMode === "cover" ? Math.max : Math.min;
    const scale = fit(innerWidth / video.videoWidth, innerHeight / video.videoHeight);
    const w = video.videoWidth * scale, h = video.videoHeight * scale, [x, y, size] = ball.seen;
    placeBall((innerWidth - w) / 2 + x * w, (innerHeight - h) / 2 + y * h, size * h, size * h / ball.pixels);
  }
  window.addEventListener("resize", showBall);
  window.addEventListener("keydown", showBall);
  video.addEventListener("resize", showBall);

  if (channel) {
    channel.addEventListener("message", (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (activeMode !== "stream") return;
      if (msg.type === "hello") {
        postChannel({ type: "ready", mode: "stream" });
      } else if (msg.type === "ball") {
        ball = msg.ball;
        showBall();
      } else if (msg.type === "stream-ready") {
        const stream = readOpenerStream();
        if (stream) attachStream(stream);
      } else if (msg.type === "fit" && (msg.value === "cover" || msg.value === "contain")) {
        fitMode = msg.value;
        applyFit();
      }
    });
  }

  window.addEventListener("pagehide", () => {
    clearInterval(pollTimer);
    video.srcObject = null;
    postChannel({ type: "closed", mode: "stream" });
    channel?.close();
  });
}

// ---------------------------------------------------------------------------
// Mode 2: Standalone Sync / OBS Browser Source mode (own WebGPU solver)
// ---------------------------------------------------------------------------
function makeDefaultConfig() {
  return {
    scene: 0,
    quality: window.innerWidth < 600 ? "eco" : "standard",
    palette: "scene",
    auto: true,
    mode: 0,
    particles: 0,
    particleColor: 0,
    grid: 320,
    iterations: 0,
    projection: true,
    vectors: false,
    shading: true,
    background: "#020308",
    transparent: forceTransparent,
    bloomEnabled: true,
    raysEnabled: false,
    tunnel: false,
    obstacle: "none",
    obstacleText: "SILLAGE",
    tool: "fluid",
    pressureSolver: "jacobi",
    advectionScheme: "euler",
    symmetry: "none",
    toneMap: "classic",
    hdr: false,
    inkCycle: true,
    inkColor: "#d24a2c",
    speed: 1,
    curl: 6,
    flow: 1,
    drag: 0.15,
    diffusion: 0,
    buoyancy: 0,
    cooling: 0.65,
    decay: 0.065,
    bloom: 1,
    threshold: 0.5,
    bloomKnee: 0.55,
    bloomRadius: 0.78,
    radius: 4,
    force: 1,
    deposit: 1,
    drawing: false,
    brush: [0.5, 0.5, 0, 0],
    brushStart: [0.5, 0.5],
    contacts: [],
    elements: [],
    wallStrokes: [],
    wallVersion: 0,
    pressure: 1,
    tilt: [0, 0]
  };
}

async function startSyncMode() {
  if (activeMode === "sync" && !canvas.hidden) return;
  activeMode = "sync";
  video.srcObject = null;
  video.hidden = true;
  canvas.hidden = false;

  const config = makeDefaultConfig();
  let solver = null;
  let paused = false;
  let reset = true;
  let dirty = true;
  let failed = false;
  let previous = 0;
  let lastGestureAt = 0;
  let gestureOverrides = null;
  let ball = null;
  let rafId = 0;

  function resizeCanvas() {
    const profile = qualityProfiles[config.quality] ?? qualityProfiles.standard;
    const rect = canvas.getBoundingClientRect();
    const scale = Math.min(
      window.devicePixelRatio || 1,
      profile.dpr,
      profile.maxPixels / Math.max(rect.width, rect.height, 1)
    );
    config.viewSpan = Math.min(1, rect.width / Math.max(1, rect.height) / 1.6) || 1;
    const width = Math.max(1, Math.round(rect.width * scale));
    const height = Math.max(1, Math.round(rect.height * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      dirty = true;
    }
  }

  const resizeObserver = new ResizeObserver(resizeCanvas);
  resizeObserver.observe(canvas);
  resizeCanvas();

  function handleError(message) {
    failed = true;
    showHint(`WebGPU : ${message}`, { sticky: true, error: true });
  }

  function showBall() {
    if (!ball) { ballCanvas.hidden = true; return; }
    const { width, height } = canvas.getBoundingClientRect();
    const v = domainView(width / Math.max(1, height), { floor: !!config.tunnel || !!config.mpmEnabled });
    const d = ball.size * height / v.sy;
    placeBall(((ball.at[0] - .5) / v.sx + .5) * width, ((ball.at[1] - .5 - v.shift) / v.sy + .5) * height, d, d / ball.pixels);
  }

  function applyStateMessage(msg) {
    if (msg.config && typeof msg.config === "object") {
      Object.assign(config, msg.config);
    }
    if (typeof msg.scene === "number" && Number.isFinite(msg.scene)) {
      config.scene = msg.scene;
    }
    if (forceTransparent) {
      config.transparent = true;
    }
    if (typeof msg.paused === "boolean") {
      paused = msg.paused;
      if (!paused) previous = 0;
    }
    if (msg.reset) {
      reset = true;
    }
    resizeCanvas();
    dirty = true;
  }

  function applyGestureMessage(msg) {
    lastGestureAt = performance.now();
    if (Array.isArray(msg.brush) && msg.brush.length === 4) {
      config.brush = [...msg.brush];
    }
    if (Array.isArray(msg.brushStart) && msg.brushStart.length === 2) {
      config.brushStart = [...msg.brushStart];
    }
    if (typeof msg.drawing === "boolean") {
      config.drawing = msg.drawing;
    }
    if (Array.isArray(msg.contacts)) {
      config.contacts = msg.contacts;
    }
    if (Array.isArray(msg.elements)) {
      config.elements = msg.elements;
    }
    if (typeof msg.pressure === "number") config.pressure = msg.pressure;
    if (Array.isArray(msg.tilt) && msg.tilt.length === 2) config.tilt = [...msg.tilt];
    if (typeof msg.eraser === "boolean") config.eraser = msg.eraser;
    if (typeof msg.barrel === "boolean") config.barrel = msg.barrel;
    if (typeof msg.tool === "string") config.tool = msg.tool;
    if (typeof msg.symmetry === "string") config.symmetry = msg.symmetry;
    if (msg.modulation && typeof msg.modulation === "object") {
      gestureOverrides = msg.modulation;
    } else if (msg.modulation === null) {
      gestureOverrides = null;
    }
    dirty = true;
  }

  let lastPhoto = null;
  async function usePhoto(photo) {
    lastPhoto = photo;
    const picture = photo ? await createImageBitmap(await (await fetch(photo)).blob()).catch(() => null) : null;
    if (solver && lastPhoto === photo) solver.setPhoto(picture);
    picture?.close();
    dirty = true;
  }

  function hear(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "state") {
      applyStateMessage(msg);
    } else if (msg.type === "gesture") {
      applyGestureMessage(msg);
    } else if (msg.type === "ball") {
      ball = msg.ball;
      dirty = true;
    } else if (msg.type === "photo") {
      usePhoto(msg.photo);
    } else if (msg.type === "hello" && solver) {
      postChannel({ type: "ready", mode: "sync" });
    }
  }
  const listen = () => channel?.addEventListener("message", event => hear(event.data));
  listen();

  try {
    solver = await makeSolver(canvas, handleError, { config });
  } catch (err) {
    handleError(err?.message || String(err));
    return;
  }

  const ready = () => postChannel({ type: "ready", mode: "sync" });
  if (farAway) relay = openRelay(hear, ready, () => {
    relay = null;
    channel = new BroadcastChannel(CHANNEL_NAME);
    listen();
    ready();
  });
  else ready();
  showHint("Mode Sync / OBS · Double-clic ou F : plein écran");

  function tick(now) {
    if (failed) return;
    if (lastGestureAt && now - lastGestureAt > 90) {
      config.brush[2] = 0;
      config.brush[3] = 0;
      if (now - lastGestureAt > 180) {
        config.drawing = false;
        config.contacts = [];
        gestureOverrides = null;
      }
    }

    // The last image stays while the engines of a new scene compile.
    const ready = solver.isReady(config);
    if (!ready) solver.prepare(config).catch(err => handleError(err?.message || String(err)));

    if (ready && (!paused || dirty || reset)) {
      const dt = reset
        ? 0
        : paused
          ? 0
          : Math.min((now - (previous || now - 16.67)) / 1000, 1 / 30) * (config.speed ?? 1);
      const live = gestureOverrides ? { ...config, ...gestureOverrides } : config;
      showBall();
      try {
        solver.frame(live, dt, reset);
      } catch (err) {
        handleError(err?.message || String(err));
        return;
      }
      reset = false;
      dirty = false;
    }
    previous = now;
    rafId = requestAnimationFrame(tick);
  }

  rafId = requestAnimationFrame(tick);

  window.addEventListener("pagehide", () => {
    cancelAnimationFrame(rafId);
    resizeObserver.disconnect();
    postChannel({ type: "closed", mode: "sync" });
    channel?.close();
    relay?.close();
  });
}

// Decide startup mode: explicit ?mode=sync forces Sync/OBS; otherwise Direct Stream if opener exists.
if (requestedMode === "sync" || !hasUsableOpener()) {
  startSyncMode();
} else {
  startStreamMode();
}
