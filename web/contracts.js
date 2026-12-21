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
  ["crimson", "Velours"], ["mercury", "Mercure"], ["magma", "Magma"], ["slime", "Biolum"]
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
  const setIf = (patch, notes, key, val, label) => {
    if (locked.has(key)) return;
    patch[key] = val;
    if (label) notes.push(label);
  };

  const isSmoke = config.mode === 4 && config.smokeVolumetric !== false;
  const isBifluid = !!config.mpmEnabled && Number(config.mpmMaterial ?? 0) >= 4;

  // A · Couleur (keeps motion & light, varies chromatic palette / phase / theme)
  const patchA = {}, notesA = [];
  if (isBifluid) {
    const themeIdx = pick([0, 1, 2, 3], Number(config.mpmBifluidTheme ?? 0));
    setIf(patchA, notesA, "mpmBifluidTheme", themeIdx, BIFLUID_THEMES[themeIdx]);
  }
  const [palKey, palName] = pick(VARIATION_PALETTES, config.palette);
  setIf(patchA, notesA, "palette", palKey, palName);
  const nextPhase = Math.floor(rng() * 360);
  setIf(patchA, notesA, "phase", nextPhase, `Phase ${nextPhase}°`);
  const nextSat = round2(0.85 + rng() * 0.5);
  setIf(patchA, notesA, "saturation", nextSat, `Sat ×${nextSat}`);
  if (isSmoke) {
    const nextTint = round2(rng());
    setIf(patchA, notesA, "smokeTint", nextTint, `Teinte ${Math.round(nextTint * 100)} %`);
  }

  // B · Lumière (keeps color & motion, varies light position, bloom, exposure, shadows)
  const patchB = {}, notesB = [];
  const nextSunX = round2(0.16 + rng() * 0.68);
  const nextSunY = round2(0.14 + rng() * 0.56);
  setIf(patchB, notesB, "sunX", nextSunX, `Lumière ${Math.round(nextSunX * 100)} %`);
  setIf(patchB, notesB, "sunY", nextSunY, null);
  const nextExp = round2(0.88 + rng() * 0.44);
  setIf(patchB, notesB, "exposure", nextExp, `Expo ×${nextExp}`);
  if (isSmoke) {
    const nextSh = round2(0.45 + rng() * 1.25);
    const nextDen = round2(0.65 + rng() * 1.15);
    setIf(patchB, notesB, "smokeShadow", nextSh, `Ombre ×${nextSh}`);
    setIf(patchB, notesB, "smokeDensity", nextDen, `Densité ×${nextDen}`);
  } else {
    const nextBloom = round2(0.25 + rng() * 1.05);
    setIf(patchB, notesB, "bloom", nextBloom, `Halo ×${nextBloom}`);
  }

  // C · Mouvement (keeps color & light, varies turbulence, drag, gravity or symmetry)
  const patchC = {}, notesC = [];
  if (config.mpmEnabled) {
    const nextGrav = round2(0.55 + rng() * 1.05);
    const nextStiff = round2(0.8 + rng() * 0.9);
    setIf(patchC, notesC, "mpmGravity", nextGrav, `Gravité ${nextGrav} g`);
    setIf(patchC, notesC, "mpmStiffness", nextStiff, `Rigidité ×${nextStiff}`);
  } else {
    const nextCurl = Math.round(rng() * 26);
    const nextDrag = round2(0.04 + rng() * 0.30);
    setIf(patchC, notesC, "curl", nextCurl, `Tourbillons ${nextCurl}`);
    setIf(patchC, notesC, "drag", nextDrag, `Frein ${nextDrag}`);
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
