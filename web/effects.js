// Short mono sounds, made once on demand. The scene supplies energy, pitch and position.
// A private random stream keeps the sounds from changing the simulation's random choices.
let seed = 937;
const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const rate = 24000;
const sustained = new Set(["water", "fuse", "fire", "grain", "air", "steam"]);
const modes = { // fundamental, resonance in seconds, two inharmonic partials
  steel: [490, .2, 2.71, 4.65], glass: [1350, .075, 2.34, 3.78],
  ceramic: [820, .034, 2.46, 4.3], ice: [1020, .016, 1.52, 2.9],
  wood: [245, .029, 2.28, 4.12], plastic: [370, .019, 1.86, 3.3],
  stone: [520, .014, 2.3, 4.1], brick: [310, .011, 1.73, 2.6], rubber: [126, .028, 1.6, 2.7],
  tooth: [610, .012, 2.2, 4.7]
};

function sample(ctx, kind) {
  const length = sustained.has(kind) ? 1.2 : { blast: 1.45, shell: 1.25, shards: .68, steel: 1.1, glass: .55 }[kind] ?? .32;
  const buffer = ctx.createBuffer(1, Math.round(rate * length), rate), out = buffer.getChannelData(0);
  // Damped resonance, optionally sliding in frequency (bubbles and elastic impacts).
  function ring(at, hz, decay, level, sweep = 0) {
    let phase = 0;
    const start = Math.round(at * rate), end = Math.min(out.length, start + 7 * decay * rate);
    for (let i = start; i < end; i++) {
      const t = (i - start) / rate;
      phase += 2 * Math.PI * hz / rate * (1 + sweep * Math.exp(-t / decay));
      out[i] += level * Math.min(1, t * 2400) * Math.sin(phase) * Math.exp(-t / decay);
    }
  }
  // Noise between two low-pass cutoffs. Short attacks leave the impact sharp without a click.
  function noise(at, low, high, attack, decay, level) {
    const a = 1 - Math.exp(-6.283 * low / rate), b = 1 - Math.exp(-6.283 * high / rate);
    const start = Math.round(at * rate), end = Math.min(out.length, start + (attack + 7 * decay) * rate);
    let fast = 0, slow = 0;
    for (let i = start; i < end; i++) {
      const t = (i - start) / rate, n = 2 * random() - 1;
      fast += b * (n - fast); slow += a * (n - slow);
      out[i] += level * (fast - slow) * (t < attack ? t / attack : Math.exp((attack - t) / decay));
    }
  }
  if (modes[kind]) {
    const [f, d, p, q] = modes[kind];
    noise(0, 170, kind === "rubber" ? 800 : 5300, .0005, .007, .72);
    ring(0, f, d, kind === "tooth" ? .13 : .34, kind === "rubber" ? .75 : .02);
    ring(0, f * p, d * .66, .21); ring(0, f * q, d * .31, .12);
    if (kind === "brick") noise(.004, 500, 3600, .002, .018, .4); // grit
    if (kind === "tooth") noise(.021, 300, 4100, .001, .006, .49);
    if (kind === "steel" || kind === "glass") ring(.001, f * 1.017, d * .9, .145);
  } else if (kind === "shards" || kind === "split") {
    const glass = kind === "shards";
    noise(0, 250, 7200, .001, .027, .9);
    for (let k = 0; k < (glass ? 24 : 9); k++) {
      const t = random() ** 2 * (glass ? .44 : .17), amp = .3 / (1 + t * 6);
      noise(t, 600, 8000, .0004, .005, amp);
      ring(t, (glass ? 1450 : 240) * (1 + 2 * random()), glass ? .038 : .012, amp * .6);
    }
  } else if (kind === "blast" || kind === "shell") {
    noise(0, 100, 5500, .001, .027, .84);
    ring(0, 53, .077, .37, 1.9);
    noise(.003, 38, 350, .017, .24, 2.3);
    noise(.09, 60, 780, .04, .25, .65);
    if (kind === "shell") for (let k = 0; k < 48; k++)
      noise(.08 + random() ** 1.6 * .68, 650, 5400, .001, .006, .06 + .2 * random());
  } else if (kind === "pop") {
    noise(0, 180, 6400, .0006, .014, 1);
    ring(0, 110, .022, .48, 2.4);
  } else if (kind === "drop") {
    noise(0, 120, 2200, .003, .021, .52);
    for (let k = 0; k < 3; k++) ring(random() * .04, 400 + 1100 * random(), .019, .19, -.42);
  } else if (kind === "water") {
    noise(0, 110, 1500, .01, 3, .18);
    for (let k = 0; k < 180; k++) {
      const t = random() * length, size = random() ** 2;
      ring(t, 260 + 1700 * size, .008 + .016 * random(), .03 + .087 * random() ** 3, -.35);
      noise(t, 320, 3200, .004, .012, .075);
    }
  } else if (kind === "fire" || kind === "fuse" || kind === "grain") {
    const fire = kind === "fire", grain = kind === "grain";
    noise(0, fire ? 65 : 1150, fire ? 480 : 5700, .01, 3, fire ? .68 : grain ? .054 : .14);
    for (let k = 0; k < (fire ? 26 : 165); k++) {
      const t = random() * length, amp = .065 + random() ** 4 * (fire ? .72 : .34);
      noise(t, fire ? 165 : 530, grain ? 3100 : 7100, .0005, .001 + .004 * random(), amp);
      if (fire) ring(t, 180 + random() * 320, .008, amp * .31, .48);
    }
  } else { // brush on silk, air or steam
    noise(0, 190, kind === "steam" ? 4800 : 1250, .01, 3, .61);
    noise(.023, 740, 4100, .06, 3, .095);
  }
  for (let i = out.length - 1; i >= 0; i--) {
    out[i] = Math.tanh(out[i]) * Math.min(1, (out.length - 1 - i) / 480);
  }
  return buffer;
}

// One source per event, including all its echoes and fragments.
export function makeMixer(ctx) {
  const master = ctx.createGain(), limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -12; limiter.knee.value = 6; limiter.ratio.value = 12;
  limiter.attack.value = .002; limiter.release.value = .16;
  // The compressor can let simultaneous impacts through during its attack.
  // Leave quiet sounds linear and round off peaks before they reach the speakers.
  const headroom = ctx.createGain(), ceiling = ctx.createWaveShaper();
  headroom.gain.value = .25;
  ceiling.curve = Float32Array.from({ length: 2049 }, (_, i) => {
    const x = (i / 1024 - 1) * 2.96;
    return Math.abs(x) < .55 ? x : Math.sign(x) * (.55 + .36 * Math.tanh((Math.abs(x) - .55) / .36));
  });
  master.connect(limiter).connect(headroom).connect(ceiling).connect(ctx.destination);
  const clips = new Map(), voices = new Map(), next = new Map();
  // `cut`: the highest notes that a soft contact lets through, in hertz.
  function play(kind, level, x = .5, pitch = 1, gap = .065, cut = 0) {
    const t = ctx.currentTime;
    // Keep some voices for sudden events, even when debris is still falling, and for shocks when it rains.
    const max = kind === "blast" || kind === "pop" ? 26 : level < .12 ? 12 : 24;
    if (level <= 0 || t < (next.get(kind) ?? 0) || voices.size >= max) return;
    next.set(kind, t + gap);
    const key = modes[kind] || sustained.has(kind) ? kind : kind + Math.floor(random() * 3);
    if (!clips.has(key)) clips.set(key, sample(ctx, kind));
    const source = ctx.createBufferSource(), gain = ctx.createGain(), pan = ctx.createStereoPanner();
    source.buffer = clips.get(key);
    source.playbackRate.value = Math.max(.55, Math.min(1.7, pitch * (.93 + .14 * random())));
    pan.pan.value = Math.max(-.8, Math.min(.8, (x - .5) * 1.6));
    gain.gain.value = Math.min(1, level);
    source.connect(gain).connect(pan);
    if (cut) { const soft = ctx.createBiquadFilter(); soft.type = "lowpass"; soft.frequency.value = Math.min(cut, .45 * ctx.sampleRate); soft.Q.value = .5; pan.connect(soft).connect(master); }
    else pan.connect(master);
    voices.set(source, gain);
    source.onended = () => voices.delete(source);
    if (sustained.has(kind)) {
      // Overlap smooth windows from different parts of the sound, even during a long pour.
      const duration = .245;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(level, t + .055);
      gain.gain.linearRampToValueAtTime(0, t + duration);
      source.start(t, random() * .72); source.stop(t + duration);
    } else source.start();
  }
  function clear() {
    const t = ctx.currentTime;
    for (const [source, gain] of voices) {
      if (gain.gain.cancelAndHoldAtTime) gain.gain.cancelAndHoldAtTime(t);
      else {
        const level = gain.gain.value;
        gain.gain.cancelScheduledValues(t);
        gain.gain.setValueAtTime(level, t);
      }
      gain.gain.setTargetAtTime(0, t, .005);
      source.stop(t + .03);
    }
    voices.clear(); next.clear();
  }
  return { play, clear, volume: v => master.gain.setTargetAtTime(v, ctx.currentTime, .015) };
}

export function bindEffects(key, allowed) {
  const check = document.getElementById("effectsOn"), slider = document.getElementById("effectsVolume");
  const button = document.getElementById("effectsButton");
  let ctx, mixer;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved) { check.checked = saved.on === true; slider.value = saved.volume; }
  } catch {}
  function update() {
    const v = Number(slider.value);
    slider.style.setProperty("--p", v + "%");
    document.getElementById("effectsValue").textContent = v + " %";
    button?.classList.toggle("audible", check.checked && v > 0);
    if (!check.checked || !v) mixer?.clear();
    mixer?.volume(v / 100);
  }
  function unavailable() {
    mixer?.clear();
    check.checked = false; check.disabled = slider.disabled = true;
    document.getElementById("effectsValue").textContent = "Indisponible";
    button?.classList.remove("audible");
  }
  function unlock() {
    if (!check.checked || check.disabled || !Number(slider.value)) return;
    try {
      if (!ctx) { ctx = new AudioContext(); mixer = makeMixer(ctx); update(); }
      if (ctx.state === "suspended") ctx.resume().catch(unavailable);
    } catch { unavailable(); }
  }
  function change() {
    update(); unlock();
    try { localStorage.setItem(key, JSON.stringify({ on: check.checked, volume: slider.value })); } catch {}
  }
  check.onchange = () => {
    if (check.checked && !Number(slider.value)) slider.value = 55;
    change();
  };
  slider.oninput = () => { check.checked = Number(slider.value) > 0; change(); };
  update();
  if (!globalThis.AudioContext) unavailable();
  for (const event of ["pointerdown", "keydown", "touchend"]) document.addEventListener(event, unlock, { capture: true, passive: true });
  const clear = () => mixer?.clear();
  document.addEventListener("visibilitychange", clear);
  window.addEventListener("pagehide", clear);
  const active = () => !!mixer && check.checked && ctx.state === "running" && !document.hidden && allowed();
  return { active, clear, play(...args) { if (active()) mixer.play(...args); } };
}
