// Pure, total arithmetic & linear-resource contracts for Sillage.
// Isolated so every invariant (bounds, exact sums, symmetry groups, GPU scopes)
// can be property-tested in Node and, if desired, proved with typescript-rattle / cargo-antt.

export const I32_MAX = 2147483647;

/**
 * Linear GPU validation/OOM error-scope guard (inspired by cargo-antt #[linear]).
 * Guarantees 1:1 pushErrorScope <-> popErrorScope even on early return or throw.
 */
export async function withErrorScope(device, filter, fn) {
  device.pushErrorScope(filter);
  let value;
  let thrown = null;
  try {
    value = await fn();
  } catch (err) {
    thrown = err;
  }
  const scopeError = await device.popErrorScope().catch(() => null);
  return { value, error: thrown ?? scopeError, thrown, scopeError };
}

/** Copies the first bytes of a GPU buffer (COPY_SRC) back to the page, without blocking it. */
export async function readFloats(device, buffer, bytes) {
  const copy = device.createBuffer({ label: "relecture", size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(buffer, 0, copy, 0, bytes);
  device.queue.submit([encoder.finish()]);
  await copy.mapAsync(GPUMapMode.READ);
  const values = new Float32Array(copy.getMappedRange().slice(0));
  copy.destroy();
  return values;
}

/**
 * A device whose create* calls each run inside their own validation scope, opened and closed in the same
 * instant. Several modules can then build at once while images are being drawn: an error always lands on the
 * module that made it, and scopes never interleave. settle() ends the watch and gives the first error, or null.
 */
export function guardedDevice(device) {
  const checks = [], bound = new Map();
  let watching = true;
  const proxy = new Proxy(device, {
    get(target, key) {
      const value = target[key];
      if (typeof value !== "function") return value;
      if (!bound.has(key)) {
        const guarded = /^create(?!.*Async$)/.test(String(key));
        bound.set(key, !guarded ? value.bind(target) : (...args) => {
          if (!watching) return value.apply(target, args);
          target.pushErrorScope("validation");
          try { return value.apply(target, args); }
          finally { checks.push(target.popErrorScope().catch(() => null)); }
        });
      }
      return bound.get(key);
    }
  });
  return {
    device: proxy,
    async settle() {
      watching = false;
      return (await Promise.all(checks)).find(Boolean) ?? null;
    }
  };
}

/**
 * Exact cumulative-rounding GIF centisecond delays.
 * Postcondition: sum(delays) === Math.round(frameCount * 100 / fps) when every step >= 2 cs.
 */
export function gifFrameDelaysCs(frameCount, fps) {
  const n = Math.max(1, Math.floor(frameCount));
  const f = Math.max(1, Number(fps) || 24);
  const delays = new Array(n);
  for (let i = 0; i < n; i++) {
    const cs = Math.round(((i + 1) * 100) / f) - Math.round((i * 100) / f);
    delays[i] = Math.max(2, cs);
  }
  return delays;
}

/**
 * Offline export substep subdivision keeping every physical step <= maxStepDt (default 1/60 s).
 * Postcondition: subN >= 1, stepDt <= maxStepDt + 1e-12, subN * stepDt === dt (within fp64 epsilon).
 */
export function exportSubstepPlan(dt, maxStepDt = 1 / 60) {
  const safeDt = Math.max(0, Number(dt) || 0);
  if (safeDt === 0) return { subN: 1, stepDt: 0 };
  const cap = Math.max(1e-6, Number(maxStepDt) || (1 / 60));
  const subN = Math.max(1, Math.ceil(safeDt / cap - 1e-6));
  return { subN, stepDt: safeDt / subN };
}

/**
 * Exact integer budget for complete symmetry groups inside a fixed stroke buffer capacity.
 * Persistent elements are reserved before gestures; no group is ever split in half.
 */
export function strokeGroupBudget(capacity, groupSize, elementGroups, gestureGroups) {
  const cap = Math.max(0, Math.floor(capacity));
  const g = Math.max(1, Math.floor(groupSize));
  const reqElem = Math.max(0, Math.floor(elementGroups));
  const reqGest = Math.max(0, Math.floor(gestureGroups));
  const maxGroups = Math.floor(cap / g);
  const emittedElements = Math.min(reqElem, maxGroups);
  const emittedGestures = Math.min(reqGest, maxGroups - emittedElements);
  const emittedGroups = emittedElements + emittedGestures;
  const requestedGroups = reqElem + reqGest;
  return {
    requestedGroups,
    emittedElements,
    emittedGestures,
    emittedGroups,
    droppedGroups: requestedGroups - emittedGroups,
    emittedStrokes: emittedGroups * g,
    requestedStrokes: requestedGroups * g
  };
}

/**
 * Resolution-independent bifluid MPM particle disc radius from actual projected 16:10 pixel area.
 * style = 0 ("Continu"): eliminates dark inter-particle gaps at 1440p/4K.
 * style = 1 ("Grains"): crisp fine individual droplets and filaments.
 */
export function bifluidRadiusPx(canvasW, canvasH, count, matId, style = 0) {
  const w = Math.max(1, Number(canvasW) || 1);
  const h = Math.max(1, Number(canvasH) || 1);
  const n = Math.max(1, Math.floor(count) || 1);
  const aspect = w / h;
  const scaleX = Math.min(1.0, aspect / 1.6);
  const scaleY = Math.min(1.0, 1.6 / aspect);
  const projArea = (w / Math.max(scaleX, 1e-3)) * (h / Math.max(scaleY, 1e-3));
  const occFrac = matId === 5 ? 0.82 : 0.42;
  const spacingPx = Math.sqrt((projArea * occFrac) / n);
  const mult = style === 1 ? 0.72 : (matId === 5 ? 1.08 : 1.14);
  return Math.max(style === 1 ? 0.95 : 1.25, Math.min(4.8, spacingPx * mult));
}

/**
 * Q1a fixed-point i32 accumulator safety check (matches p2g FP_SCALE = 65536).
 * Returns exact maximum safe worst-case contributions before hitting I32_MAX.
 */
export function mpmAtomicBoundCheck(maxContributions, maxAbsValue, fpScale = 65536) {
  const perItem = Math.round(Math.abs(maxAbsValue) * fpScale);
  const maxSafeCount = perItem > 0 ? Math.floor(I32_MAX / perItem) : Infinity;
  const worstSum = BigInt(Math.max(0, Math.floor(maxContributions))) * BigInt(perItem);
  return {
    perItem,
    maxSafeCount,
    worstSum,
    safe: worstSum <= BigInt(I32_MAX)
  };
}

/**
 * Deterministic 32-bit PRNG (Mulberry32) for reproducible C2 directed variations.
 */
export function makeSeededRng(seed = 1) {
  let a = (Math.floor(seed) | 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VARIATION_PALETTES = [
  ["mineral", "Minérale"], ["boreal", "Boréale"], ["ember", "Braise"],
  ["orchid", "Orchidée"], ["graphite", "Graphite"], ["aero", "Aéro"],
  ["spectrum", "Spectre"], ["tide", "Houles"], ["orb", "Bille d’encre"],
  ["crimson", "Velours"], ["lacquer", "Laque rouge"], ["patina", "Cuivre patiné"], ["plasma", "Plasma violet"], ["silk", "Soie changeante"], ["mercury", "Mercure"], ["magma", "Magma"], ["slime", "Biolum"]
];
const BIFLUID_THEMES = ["Or & Ardoise", "Indigo & Ivoire", "Corail & Émeraude", "Palette active"];
const VARIATION_SYMMETRIES = [["none", "Aucune"], ["mirror", "Miroir"], ["r3", "×3"], ["r4", "×4"], ["r6", "×6"]];

/**
 * C2 Directed Variations: produces 3 reproducible, bounded interpretations (A Color, B Light, C Motion).
 * Contract: no key in `lockedKeys` is ever present in any returned `patch`.
 */
export function generateVariations(config, seed = 1, lockedKeys = []) {
  const locked = new Set(lockedKeys ?? []);
  const rng = makeSeededRng(seed);
  const pick = (arr, avoid) => {
    const pool = arr.filter(x => (Array.isArray(x) ? x[0] : x) !== avoid);
    const src = pool.length ? pool : arr;
    return src[Math.floor(rng() * src.length)];
  };
  const round2 = v => Math.round(v * 100) / 100;
  const fr = v => String(v).replace(".", ",");
  const setIf = (patch, notes, key, val, label) => {
    if (locked.has(key)) return;
    patch[key] = val;
    if (label) notes.push(label);
  };

  const isSmoke = config.mode === 4 && config.smokeVolumetric !== false;
  const isBifluid = !!config.mpmEnabled && [4, 5].includes(Number(config.mpmMaterial ?? 0));

  // A · Couleur (keeps motion & light, varies chromatic palette / phase / theme)
  const patchA = {}, notesA = [];
  if (isBifluid) {
    const themeIdx = pick([0, 1, 2, 3], Number(config.mpmBifluidTheme ?? 0));
    setIf(patchA, notesA, "mpmBifluidTheme", themeIdx, BIFLUID_THEMES[themeIdx]);
  }
  const [palKey, palName] = pick(VARIATION_PALETTES, config.palette);
  setIf(patchA, notesA, "palette", palKey, palName);
  // At least 40 degrees away from the current phase, so the change always shows.
  const nextPhase = Math.round(((Number(config.phase) || 0) + 40 + rng() * 280) % 360);
  setIf(patchA, notesA, "phase", nextPhase, `Phase ${nextPhase}°`);
  const nextSat = round2(0.85 + rng() * 0.5);
  setIf(patchA, notesA, "saturation", nextSat, `Saturation ×${fr(nextSat)}`);
  if (isSmoke) {
    const nextTint = round2(rng());
    setIf(patchA, notesA, "smokeTint", nextTint, `Teinte ${Math.round(nextTint * 100)} %`);
  }

  // B · Lumière (keeps color & motion, varies light position, bloom, exposure, shadows)
  const patchB = {}, notesB = [];
  const nextSunX = round2(0.16 + rng() * 0.68);
  const nextSunY = round2(0.14 + rng() * 0.56);
  // Moving a light that lights nothing would be a change nobody can see.
  if (isSmoke || config.raysEnabled || config.swarm || config.mode === 16 || config.volume25d) {
    setIf(patchB, notesB, "sunX", nextSunX, `Lumière ${nextSunX < .4 ? "à gauche" : nextSunX > .6 ? "à droite" : "au centre"}`);
    setIf(patchB, notesB, "sunY", nextSunY, null);
  }
  const nextExp = round2(0.88 + rng() * 0.44);
  setIf(patchB, notesB, "exposure", nextExp, `Luminosité ×${fr(nextExp)}`);
  if (isSmoke) {
    const nextSh = round2(0.45 + rng() * 1.25);
    const nextDen = round2(0.65 + rng() * 1.15);
    setIf(patchB, notesB, "smokeShadow", nextSh, `Ombre ×${fr(nextSh)}`);
    setIf(patchB, notesB, "smokeDensity", nextDen, `Densité ×${fr(nextDen)}`);
  } else if (config.bloomEnabled) {
    const nextBloom = round2(0.25 + rng() * 1.05);
    setIf(patchB, notesB, "bloom", nextBloom, `Halo ×${fr(nextBloom)}`);
  }

  // C · Mouvement (keeps color & light, varies turbulence, drag, gravity or symmetry)
  const patchC = {}, notesC = [];
  if (config.mpmEnabled) {
    const nextGrav = round2(0.55 + rng() * 1.05);
    const nextStiff = round2(0.8 + rng() * 0.9);
    setIf(patchC, notesC, "mpmGravity", nextGrav, `Gravité ${fr(nextGrav)} g`);
    setIf(patchC, notesC, "mpmStiffness", nextStiff, `Rigidité ×${fr(nextStiff)}`);
  } else {
    const nextCurl = Math.round(rng() * 26);
    const nextDrag = round2(0.04 + rng() * 0.30);
    setIf(patchC, notesC, "curl", nextCurl, `Tourbillons ${nextCurl}`);
    setIf(patchC, notesC, "drag", nextDrag, `Frein ${fr(nextDrag)}`);
    if (!config.tunnel) {
      const [symKey, symName] = pick(VARIATION_SYMMETRIES, config.symmetry ?? "none");
      setIf(patchC, notesC, "symmetry", symKey, `Symétrie ${symName}`);
    }
  }

  return [
    { id: "A", label: "A · Couleur", blurb: "Même mouvement, nouvelle palette", patch: patchA, summary: notesA.join(" · ") || "Verrouillé" },
    { id: "B", label: "B · Lumière", blurb: "Mêmes teintes, nouvel éclairage", patch: patchB, summary: notesB.join(" · ") || "Verrouillé" },
    { id: "C", label: "C · Mouvement", blurb: "Mêmes teintes, autre dynamique", patch: patchC, summary: notesC.join(" · ") || "Verrouillé" }
  ];
}

export const TIMELINE_TRACK_DEFS = [
  { key: "sunX", label: "Lumière X", min: 0.05, max: 0.95, circular: 0 },
  { key: "sunY", label: "Lumière Y", min: 0.05, max: 0.95, circular: 0 },
  { key: "smokeDensity", label: "Densité fumée", min: 0.1, max: 2.5, circular: 0 },
  { key: "phase", label: "Phase couleur", min: 0, max: 360, circular: 360 }
];

export function createEmptyTimeline(duration = 6) {
  const safeDur = [4, 6, 8].includes(Number(duration)) ? Number(duration) : 6;
  return {
    duration: safeDur,
    tracks: TIMELINE_TRACK_DEFS.map(d => ({ key: d.key, label: d.label, circular: d.circular, keys: [] }))
  };
}

/**
 * Shortest-arc circular interpolation (e.g. hue phase in degrees [0, 360)).
 */
export function lerpCircular(a, b, u, period = 360) {
  const half = period * 0.5;
  const delta = ((((b - a) % period) + period + half) % period) - half;
  return (((a + delta * u) % period) + period) % period;
}

/**
 * Pure C3 Timeline evaluator with smooth cosine ease and shortest-arc circular phase.
 */
export function evaluateTimeline(timeline, timeSec) {
  const patch = {};
  if (!timeline || !Array.isArray(timeline.tracks)) return patch;
  const dur = Math.max(0.5, Number(timeline.duration) || 6);
  const t = (((Number(timeSec) || 0) % dur) + dur) % dur;

  for (const track of timeline.tracks) {
    if (!track || !Array.isArray(track.keys) || !track.keys.length) continue;
    const sorted = [...track.keys].sort((a, b) => a.t - b.t);
    if (sorted.length === 1) {
      patch[track.key] = sorted[0].v;
      continue;
    }
    let k0 = sorted[0], k1 = sorted[sorted.length - 1];
    if (t <= sorted[0].t) {
      patch[track.key] = sorted[0].v;
      continue;
    }
    if (t >= sorted[sorted.length - 1].t) {
      patch[track.key] = sorted[sorted.length - 1].v;
      continue;
    }
    for (let i = 0; i < sorted.length - 1; i++) {
      if (t >= sorted[i].t && t <= sorted[i + 1].t) {
        k0 = sorted[i]; k1 = sorted[i + 1]; break;
      }
    }
    const span = Math.max(1e-6, k1.t - k0.t);
    const rawU = Math.max(0, Math.min(1, (t - k0.t) / span));
    const u = 0.5 - 0.5 * Math.cos(Math.PI * rawU);
    patch[track.key] = track.circular > 0
      ? lerpCircular(k0.v, k1.v, u, track.circular)
      : k0.v + (k1.v - k0.v) * u;
  }
  return patch;
}

export function upsertKeyframe(timeline, key, timeSec, value, tol = 0.08) {
  const dur = Math.max(0.5, Number(timeline?.duration) || 6);
  const t = Math.round(Math.max(0, Math.min(dur, Number(timeSec) || 0)) * 20) / 20;
  const v = Number(value);
  if (!Number.isFinite(v)) return timeline;
  return {
    duration: dur,
    tracks: (timeline?.tracks ?? createEmptyTimeline(dur).tracks).map(tr => {
      if (tr.key !== key) return tr;
      const kept = tr.keys.filter(k => Math.abs(k.t - t) > tol);
      kept.push({ t, v });
      kept.sort((a, b) => a.t - b.t);
      return { ...tr, keys: kept };
    })
  };
}

export function removeKeyframe(timeline, key, timeSec, tol = 0.08) {
  if (!timeline) return timeline;
  return {
    ...timeline,
    tracks: timeline.tracks.map(tr => tr.key !== key ? tr : { ...tr, keys: tr.keys.filter(k => Math.abs(k.t - timeSec) > tol) })
  };
}

/**
 * Roadmap C3 "Phare" 6-second lighthouse sequence.
 */
export function buildLighthouseTimeline() {
  return {
    duration: 6,
    tracks: [
      { key: "sunX", label: "Lumière X", circular: 0, keys: [{ t: 0, v: 0.24 }, { t: 1.5, v: 0.54 }, { t: 3, v: 0.80 }, { t: 4.5, v: 0.52 }, { t: 6, v: 0.24 }] },
      { key: "sunY", label: "Lumière Y", circular: 0, keys: [{ t: 0, v: 0.42 }, { t: 1.5, v: 0.24 }, { t: 3, v: 0.36 }, { t: 4.5, v: 0.26 }, { t: 6, v: 0.42 }] },
      { key: "smokeDensity", label: "Densité fumée", circular: 0, keys: [{ t: 0, v: 1.1 }, { t: 3, v: 1.35 }, { t: 4.5, v: 0.72 }, { t: 6, v: 1.1 }] },
      { key: "phase", label: "Phase couleur", circular: 360, keys: [{ t: 0, v: 0 }, { t: 3, v: 170 }, { t: 6, v: 0 }] }
    ]
  };
}

/**
 * Fail-closed validator for timeline payloads stored inside .sillage.json projects.
 */
export function validateTimeline(tl) {
  if (tl === null || tl === undefined) return null;
  if (typeof tl !== "object" || Array.isArray(tl)) return "partition temporelle illisible.";
  if (![4, 6, 8].includes(tl.duration)) return "durée de partition non prise en charge.";
  if (!Array.isArray(tl.tracks) || tl.tracks.length > 16) return "pistes de partition illisibles.";
  const allowedKeys = new Set(TIMELINE_TRACK_DEFS.map(d => d.key));
  for (const tr of tl.tracks) {
    if (!tr || typeof tr !== "object" || !allowedKeys.has(tr.key) || !Array.isArray(tr.keys) || tr.keys.length > 128) return "piste de partition invalide.";
    for (const k of tr.keys) {
      if (!k || typeof k.t !== "number" || !Number.isFinite(k.t) || k.t < 0 || k.t > tl.duration || typeof k.v !== "number" || !Number.isFinite(k.v)) return "image clé invalide.";
    }
  }
  return null;
}

const CROP_RATIOS = { "1:1": 1, "16:9": 16 / 9, "9:16": 9 / 16 };

/**
 * E2: Exact centered integer crop rectangle for framing guides & exports.
 * Postcondition: 0 <= x, 0 <= y, x + width <= canvasW, y + height <= canvasH, width >= 1, height >= 1.
 */
export function computeCropRect(canvasW, canvasH, aspectKey = "full") {
  const w = Math.max(1, Math.round(Number(canvasW) || 1));
  const h = Math.max(1, Math.round(Number(canvasH) || 1));
  const ratio = CROP_RATIOS[aspectKey];
  if (!ratio) return { x: 0, y: 0, width: w, height: h, ratio: w / h };
  let cw = w, ch = h;
  if (w / h > ratio) {
    cw = Math.max(1, Math.min(w, Math.round(h * ratio)));
  } else {
    ch = Math.max(1, Math.min(h, Math.round(w / ratio)));
  }
  const x = Math.floor((w - cw) / 2);
  const y = Math.floor((h - ch) / 2);
  return { x, y, width: cw, height: ch, ratio };
}

/**
 * C5: Guided pedagogical Lab tracks (prediction, isolated variable, gesture, 2D model limit).
 */
export const LAB_GUIDED_TRACKS = [
  {
    id: "plume",
    title: "Pourquoi le panache monte-t-il ?",
    targetType: "experiment",
    targetKey: "heat",
    variable: "Flottabilité thermique (0 vs 160 · unité de simulation)",
    prediction: "À droite, l’encre chaude pousse vers le haut et s’enroule en champignon convectif ; à gauche, elle reste inerte.",
    limit2d: "Modèle 2D Boussinesq sans rayonnement 3D ni changement de phase."
  },
  {
    id: "pressure",
    title: "Que change la pression ?",
    targetType: "experiment",
    targetKey: "projection",
    variable: "Projection incompressible (désactivée vs 36 passes)",
    prediction: "Sans projection (A), le fluide se comprime et traverse les zones ; avec pression (B), il contourne et crée des tourbillons.",
    limit2d: "Écoulement 2D incompressible sur grille MAC finie."
  },
  {
    id: "inversion",
    title: "Quand deux couches s’inversent-elles ?",
    targetType: "look",
    targetKey: "mpmrayleigh",
    variable: "Rapport de densité (ρ argent = 1,48 sur ρ or = 1,0)",
    prediction: "La couche lourde supérieure plonge pendant que la couche légère remonte en panaches de Rayleigh-Taylor.",
    limit2d: "MLS-MPM 2D faiblement compressible sans tension de surface."
  }
];

/**
 * C5: Pure CSV formatter for Lab A/B measurements (no media, explicit simulation units).
 */
export function formatMeasurementsCsv(meta, rows) {
  const esc = v => String(v ?? "").replace(/[\r\n,]+/g, " ").trim();
  const lines = [
    `# Sillage · Mesures Laboratoire (unité de simulation)`,
    `# experience=${esc(meta?.name || "personnalisee")},parametre=${esc(meta?.param || "comparaison")},date=${esc(meta?.date || "")}`,
    "t_s,a_energie_cinetique,b_energie_cinetique,a_divergence_rms,b_divergence_rms,ecart_energie"
  ];
  // A value that was not measured stays an empty cell: never a made-up zero.
  const cell = (v, digits) => typeof v === "number" && Number.isFinite(v) ? v.toFixed(digits) : "";
  for (const r of rows ?? []) {
    const gap = cell(r.aEnergy, 6) && cell(r.bEnergy, 6) ? Math.abs(r.bEnergy - r.aEnergy) : null;
    lines.push([cell(r.t, 3), cell(r.aEnergy, 6), cell(r.bEnergy, 6), cell(r.aDiv, 6), cell(r.bDiv, 6), cell(gap, 6)].join(","));
  }
  return lines.join("\n") + "\n";
}

/**
 * C1: which saved snapshot to offer back. While this session has saved nothing, the last
 * one is the lost work; afterwards the last one is what is on screen, so offer the one before.
 */
export function pickRecoverySnapshot(latest, previous, session) {
  if (latest && latest.session !== session) return latest;
  return previous ?? null;
}

/**
 * What part of the domain (16:10) a canvas of this aspect shows: scale on each axis, and the vertical
 * shift of scenes that keep their floor in view. The same mapping as viewUv in fluid.wgsl.
 */
export function domainView(aspect, { swarm = false, floor = false } = {}) {
  if (swarm) return { sx: Math.max(1, aspect / 1.6), sy: Math.max(1, 1.6 / aspect), shift: 0 };
  const sx = Math.min(1, aspect / 1.6), sy = Math.min(1, 1.6 / aspect);
  return { sx, sy, shift: floor ? (1 - sy) / 2 : 0 };
}

/**
 * C1: next contents of the two slots after a save. The older slot only moves when a new
 * session writes for the first time: editing never overwrites the previous session's work.
 */
export function rotateRecovery(latest, previous, payload) {
  const older = latest && latest.session !== payload.session ? latest : previous ?? null;
  return { latest: payload, previous: older };
}

/**
 * P1: Pure percentile summary (p50, p95, p99, max) on raw GPU frame samples.
 * Never returns fabricated 0 ms for an empty sample set (count: 0, null metrics).
 */
export function computePercentiles(values) {
  const clean = (values ?? []).filter(v => typeof v === "number" && Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  const n = clean.length;
  if (!n) return { count: 0, p50: null, p95: null, p99: null, max: null };
  const at = p => clean[Math.min(n - 1, Math.floor(p * (n - 1)))];
  return {
    count: n,
    p50: +at(0.50).toFixed(3),
    p95: +at(0.95).toFixed(3),
    p99: +at(0.99).toFixed(3),
    max: +clean[n - 1].toFixed(3)
  };
}

// How many fixed simulation steps a frame owes. The same second gives the same number of steps on any
// screen; past `max` the backlog is dropped, so a slow frame never starts a spiral of slower ones.
export function fixedSteps(owed, dt, rate, max) {
  const total = (Number.isFinite(owed) ? Math.max(0, owed) : 0) + (Number.isFinite(dt) ? Math.max(0, dt) : 0) * rate;
  const due = Math.floor(total + 1e-6);
  return due > max ? { steps: max, owed: 0 } : { steps: due, owed: Math.max(0, total - due) };
}
