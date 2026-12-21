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
