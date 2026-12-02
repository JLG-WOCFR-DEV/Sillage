// Studio inputs: audio reactivity, timestamped gesture takes and the webcam.

// Band energies from an audio file or the microphone, with bass onset detection.
export function makeAudio() {
  let context = null, analyser = null, source = null, stream = null, element = null, bins = null;
  let average = 0, cooldown = 0;
  const state = { bass: 0, mid: 0, high: 0, level: 0, onset: false, active: false, label: "" };
  function connect(node, audible) {
    analyser = context.createAnalyser();
    analyser.fftSize = 4096; analyser.smoothingTimeConstant = .5;
    node.connect(analyser);
    if (audible) analyser.connect(context.destination);
    bins = new Uint8Array(analyser.frequencyBinCount);
  }
  function stop() {
    if (element) { element.pause(); URL.revokeObjectURL(element.src); element = null; }
    stream?.getTracks().forEach(track => track.stop()); stream = null;
    source?.disconnect(); analyser?.disconnect(); source = analyser = null;
    Object.assign(state, { bass: 0, mid: 0, high: 0, level: 0, onset: false, active: false, label: "" });
  }
  async function useFile(file) {
    stop();
    context ??= new AudioContext();
    element = new Audio(URL.createObjectURL(file)); element.loop = true;
    source = context.createMediaElementSource(element);
    connect(source, true);
    await context.resume(); await element.play();
    Object.assign(state, { active: true, label: file.name });
  }
  async function useMicrophone() {
    stop();
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    context ??= new AudioContext();
    source = context.createMediaStreamSource(stream);
    connect(source, false);
    await context.resume();
    Object.assign(state, { active: true, label: "Microphone" });
  }
  // What the computer plays: Windows captures it through WASAPI loopback, macOS
  // 14.2+ through ScreenCaptureKit, once the user ticks "share system audio".
  async function useSystemAudio() {
    stop();
    if (!navigator.mediaDevices?.getDisplayMedia) throw Error("capture d’écran indisponible ici");
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 1, width: 64, height: 64 },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
      systemAudio: "include", windowAudio: "system", selfBrowserSurface: "exclude", surfaceSwitching: "exclude", monitorTypeSurfaces: "include"
    });
    const tracks = stream.getAudioTracks();
    if (!tracks.length) { stop(); throw Error("aucun son partagé, cochez « Partager l’audio du système »"); }
    context ??= new AudioContext();
    source = context.createMediaStreamSource(new MediaStream(tracks));
    connect(source, false);
    tracks[0].addEventListener("ended", () => { stop(); onEnded?.(); });
    await context.resume();
    Object.assign(state, { active: true, label: "Son du système" });
  }
  let onEnded = null;
  function sample(dt) {
    state.onset = false;
    if (!analyser) return state;
    analyser.getByteFrequencyData(bins);
    const hz = context.sampleRate / analyser.fftSize;
    const band = (low, high) => {
      let sum = 0, n = 0;
      for (let i = Math.max(1, Math.floor(low / hz)); i <= Math.min(bins.length - 1, Math.ceil(high / hz)); i++) { sum += bins[i]; n++; }
      return n ? sum / n / 255 : 0;
    };
    const bass = band(30, 160), mid = band(160, 2000), high = band(2000, 9000);
    const k = 1 - Math.exp(-Math.max(dt, 1 / 120) * 16);
    state.bass += (bass - state.bass) * k; state.mid += (mid - state.mid) * k; state.high += (high - state.high) * k;
    state.level = (state.bass + state.mid + state.high) / 3;
    cooldown -= dt;
    if (bass > average * 1.32 + .06 && cooldown <= 0) { state.onset = true; cooldown = .24; }
    average += (bass - average) * (1 - Math.exp(-Math.max(dt, 1 / 120) * 2.2));
    return state;
  }
  // Log-spaced bar heights (0–1) from 30 Hz to 16 kHz, for the spectrum display.
  function spectrum(count) {
    const out = new Float32Array(count);
    if (!analyser) return out;
    const hz = context.sampleRate / analyser.fftSize;
    for (let k = 0; k < count; k++) {
      const low = 40 * Math.pow(16000 / 40, k / count), high = 40 * Math.pow(16000 / 40, (k + 1) / count);
      let peak = 0;
      for (let i = Math.max(1, Math.floor(low / hz)); i <= Math.min(bins.length - 1, Math.ceil(high / hz)); i++) peak = Math.max(peak, bins[i]);
      out[k] = peak / 255;
    }
    return out;
  }
  return { useFile, useMicrophone, useSystemAudio, stop, sample, spectrum, state, set onEnded(fn) { onEnded = fn; },
    systemAudioAvailable: () => !!navigator.mediaDevices?.getDisplayMedia && !/android|iphone|ipad/i.test(navigator.userAgent) };
}

// Per-frame parameter changes driven by the music. Returns null when silent.
export function audioModulation(config, audio) {
  if (!audio.active) return null;
  const g = config.audioGain ?? 1;
  return {
    curl: Math.min(50, (config.curl ?? 6) * (1 + 2.2 * g * audio.bass)),
    flow: (config.flow ?? 1) * (1 + 1.4 * g * audio.mid),
    exposure: (config.exposure ?? 1) * (1 + .3 * g * audio.level),
    bloom: (config.bloom ?? 1) * (1 + .9 * g * audio.bass),
    phase: ((config.phase ?? 0) + 120 * g * audio.high) % 360,
    fringe: (config.fringe ?? 0) + .8 * g * audio.bass
  };
}

// A take stores, frame by frame, the time step and every input that reaches the
// solver. Replaying it from the same reset reproduces the same fluid.
export function makeGestureTake() {
  let take = null, playback = null, started = 0, lastElements = null;
  const clone = value => JSON.parse(JSON.stringify(value));
  return {
    get recording() { return !!take; },
    get playing() { return !!playback; },
    get progress() { return playback ? playback.index / playback.take.frames.length : 0; },
    start(meta) { take = { version: 1, created: new Date().toISOString(), ...clone(meta), frames: [] }; started = performance.now(); lastElements = null; },
    capture(config, dt, modulation) {
      if (!take || (dt === 0 && !config.drawing)) return;
      const frame = {
        t: Math.round(performance.now() - started), dt,
        drawing: !!config.drawing, brush: [...config.brush], brushStart: [...(config.brushStart ?? config.brush.slice(0, 2))],
        contacts: (config.contacts ?? []).map(c => ({ start: [...c.start], end: [...c.end], force: [...c.force], ...(Number.isFinite(c.hue) ? { hue: c.hue } : {}), pressure: c.pressure ?? 1, tilt: c.tilt ?? [0, 0], eraser: !!c.eraser, barrel: !!c.barrel })),
        pressure: config.pressure ?? 1, tilt: config.tilt ?? [0, 0], eraser: !!config.eraser, barrel: !!config.barrel, tool: config.tool, symmetry: config.symmetry
      };
      if (modulation) frame.modulation = modulation;
      const elements = JSON.stringify(config.elements ?? []);
      if (elements !== lastElements) { frame.elements = JSON.parse(elements); lastElements = elements; }
      take.frames.push(frame);
    },
    stop() { const done = take; take = null; return done?.frames.length ? done : null; },
    play(recorded) { playback = { take: recorded, index: 0 }; },
    next() {
      if (!playback) return null;
      const frame = playback.take.frames[playback.index++];
      if (!frame) playback = null;
      return frame ?? null;
    },
    cancel() { playback = null; }
  };
}
export function validTake(value) {
  return value && value.version === 1 && Array.isArray(value.frames) && value.frames.length > 0 &&
    value.frames.every(f => Number.isFinite(f.dt) && f.dt >= 0 && f.dt <= .1 && Array.isArray(f.brush) && f.brush.length === 4 &&
      f.brush.every(Number.isFinite) && Array.isArray(f.contacts ?? []));
}

// Mirrored webcam frames, cropped to the 16:10 domain at the reference grid size.
export async function startCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 400 }, facingMode: "user" }, audio: false });
  const video = document.createElement("video");
  video.srcObject = stream; video.muted = true; video.playsInline = true;
  await video.play();
  const canvas = document.createElement("canvas"); canvas.width = 320; canvas.height = 200;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  let lastTime = -1;
  return {
    grab() {
      if (video.readyState < 2 || video.currentTime === lastTime) return null;
      lastTime = video.currentTime;
      const w = video.videoWidth, h = video.videoHeight, s = Math.max(320 / w, 200 / h);
      context.setTransform(-1, 0, 0, 1, 320, 0);
      context.drawImage(video, (320 - w * s) / 2, (200 - h * s) / 2, w * s, h * s);
      return canvas;
    },
    canvas,
    stop() { stream.getTracks().forEach(track => track.stop()); video.srcObject = null; canvas.remove(); }
  };
}

// Recording settings: H.264 in MP4 first (Media Foundation on Windows, VideoToolbox
// on macOS encode it in hardware), at a bitrate scaled to the surface.
// `quality` scales the bitrate: .55 standard, 1 high, 2 max.
export function recordingOptions(width, height, fps = 60, quality = 1) {
  const types = ["video/mp4;codecs=avc1.640033", "video/mp4;codecs=avc1.4d0033", "video/mp4;codecs=avc1", "video/mp4",
    "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
  const mimeType = typeof MediaRecorder !== "undefined" ? types.find(t => MediaRecorder.isTypeSupported(t)) ?? "" : "";
  const videoBitsPerSecond = Math.round(Math.min(80e6 * quality, Math.max(8e6 * quality, width * height * fps * .14 * quality)));
  return { mimeType, videoBitsPerSecond, extension: mimeType.includes("mp4") ? "mp4" : "webm" };
}
// Asks WebCodecs whether a hardware H.264 encoder takes this size at 60 fps.
export async function probeHardwareVideo(width = 1920, height = 1080) {
  if (typeof VideoEncoder === "undefined") return null;
  for (const codec of ["avc1.640033", "avc1.4d0033"]) {
    try {
      const { supported } = await VideoEncoder.isConfigSupported({ codec, width, height, framerate: 60, bitrate: 20e6, hardwareAcceleration: "prefer-hardware" });
      if (supported) return { codec: "H.264", profile: codec.startsWith("avc1.64") ? "High" : "Main" };
    } catch {}
  }
  return null;
}
