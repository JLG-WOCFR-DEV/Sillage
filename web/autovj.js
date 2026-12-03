// Auto-VJ DSP & Choreography Engine (zero dependencies, pure ES module).
// Real-time spectral flux, autocorrelation BPM estimator with parabolic peak
// interpolation & octave disambiguation, phase-locked beat clock, drop detector,
// manual Tap Tempo, and beat/phrase-synced choreography for Sillage.

const SAMPLE_RATE_HZ = 60;
const TICK_DT = 1 / SAMPLE_RATE_HZ;
const TICK_EPS = 1e-6;
const RING_SECONDS = 6;
const RING_SIZE = SAMPLE_RATE_HZ * RING_SECONDS; // 360 samples at 60 Hz

const MIN_BPM = 70;
const MAX_BPM = 170;
const PREFERRED_BPM = 120;
const TEMPO_PRIOR_SIGMA_OCT = 0.55;

const TAP_MIN_BPM = 60;
const TAP_MAX_BPM = 190;
const MAX_TAP_INTERVALS = 6;
const TAP_TIMEOUT_MS = 2500;

const DROP_COOLDOWN_SEC = 8.0;
const SHORT_RMS_TAU_SEC = 0.5;
const LONG_EMA_TAU_SEC = 8.0;
const PEAK_RELEASE_TAU_SEC = 0.9;
const FAST_ENV_TAU_SEC = 0.12;
const BREAKDOWN_MIN_SEC = 1.5;
const BREAKDOWN_GRACE_SEC = 1.5;

const MAX_SPECTRUM_BINS = 2048;

// Safe, high-visual-impact curated pools matching web/experiments.js,
// web/solver.js, and web/settings.js (avoiding static/paused/1M-grain modes).
export const AUTO_VJ_LOOKS = Object.freeze([
  "silk",
  "aurora",
  "plasma",
  "splash",
  "lava",
  "dust",
  "waves",
  "orb"
]);

export const AUTO_VJ_PALETTES = Object.freeze([
  "mineral",
  "boreal",
  "ember",
  "orchid",
  "spectrum",
  "tide",
  "orb",
  "crimson",
  "aero"
]);

export const AUTO_VJ_SYMMETRIES = Object.freeze([
  "none",
  "mirror",
  "r4",
  "r6",
  "k6"
]);

const DROP_SYMMETRIES = Object.freeze(["k6", "r6"]);

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

function tempoPrior(bpm, preferredBpm = PREFERRED_BPM, sigmaOct = TEMPO_PRIOR_SIGMA_OCT) {
  if (bpm <= 0) return 0;
  const dist = Math.log2(bpm / preferredBpm);
  return Math.exp(-0.5 * (dist / sigmaOct) ** 2);
}

/**
 * Pure autocorrelation BPM estimator over an onset / spectral-flux series.
 * Uses 3-tap symmetric smoothing, unbiased Pearson-normalized autocorrelation,
 * harmonic comb reinforcement, Gaussian log-tempo prior, explicit half/double
 * octave disambiguation, and parabolic peak interpolation.
 *
 * @param {ArrayLike<number>} fluxSeries Ordered oldest-to-newest flux samples.
 * @param {number} [sampleRateHz=60] Sampling rate of fluxSeries in Hz.
 * @param {object} [options] Optional bounds and pre-allocated scratch buffers.
 * @returns {{ bpm: number, confidence: number, lag: number }}
 */
export function estimateBpmFromOnsets(fluxSeries, sampleRateHz = SAMPLE_RATE_HZ, options = null) {
  const n = fluxSeries ? (options?.length ?? fluxSeries.length) : 0;
  const sr = Number.isFinite(sampleRateHz) && sampleRateHz > 0 ? sampleRateHz : SAMPLE_RATE_HZ;
  const minBpm = options?.minBpm ?? MIN_BPM;
  const maxBpm = options?.maxBpm ?? MAX_BPM;
  const preferredBpm = options?.preferredBpm ?? PREFERRED_BPM;
  const sigmaOct = options?.sigmaOctaves ?? TEMPO_PRIOR_SIGMA_OCT;

  const minLag = Math.max(2, Math.floor((60 * sr) / maxBpm));
  const maxLag = Math.ceil((60 * sr) / minBpm);

  if (n < Math.max(maxLag + 8, Math.round(sr * 1.5))) {
    return { bpm: 0, confidence: 0, lag: 0 };
  }

  const scratch = options?.scratch ?? null;
  const centered = scratch?.centered && scratch.centered.length >= n
    ? scratch.centered
    : new Float32Array(n);

  // Light symmetric [0.25, 0.5, 0.25] smoothing widens 1-sample impulses so
  // non-integer beat periods produce smooth, accurately interpolable peaks.
  let sum = 0;
  let peakFlux = 0;
  for (let i = 0; i < n; i++) {
    const prev = i > 0 ? fluxSeries[i - 1] : fluxSeries[0];
    const curr = fluxSeries[i];
    const next = i + 1 < n ? fluxSeries[i + 1] : fluxSeries[n - 1];
    const s = 0.25 * prev + 0.5 * curr + 0.25 * next;
    centered[i] = s;
    sum += s;
    if (s > peakFlux) peakFlux = s;
  }

  if (peakFlux < 1e-5) {
    return { bpm: 0, confidence: 0, lag: 0 };
  }

  const mean = sum / n;
  let energy = 0;
  for (let i = 0; i < n; i++) {
    const v = centered[i] - mean;
    centered[i] = v;
    energy += v * v;
  }

  if (energy < 1e-9) {
    return { bpm: 0, confidence: 0, lag: 0 };
  }

  const acfMinLag = Math.max(2, Math.floor(minLag * 0.5) - 1);
  const acfMaxLag = Math.min(n - 6, Math.max(maxLag + 2, maxLag * 2 + 2));
  const acfLen = acfMaxLag + 2;
  const acf = scratch?.acf && scratch.acf.length >= acfLen
    ? scratch.acf
    : new Float32Array(acfLen);

  // Compute Pearson-normalized autocorrelation over each overlapping window.
  for (let lag = acfMinLag; lag <= acfMaxLag; lag++) {
    let num = 0;
    let e1 = 0;
    let e2 = 0;
    const len = n - lag;
    for (let i = 0; i < len; i++) {
      const a = centered[i];
      const b = centered[i + lag];
      num += a * b;
      e1 += a * a;
      e2 += b * b;
    }
    const denom = Math.sqrt(e1 * e2);
    acf[lag] = denom > 1e-12 ? num / denom : 0;
  }

  // Score candidate lags inside [minLag, maxLag] using comb reinforcement + prior.
  let bestLag = -1;
  let bestScore = 0;
  const searchMax = Math.min(maxLag, acfMaxLag - 1);
  const searchMin = Math.max(minLag, acfMinLag + 1);

  for (let lag = searchMin; lag <= searchMax; lag++) {
    const r1 = acf[lag];
    if (r1 <= 0) continue;
    // Prefer local maxima; still allow plateau edges if strictly positive.
    if (r1 < acf[lag - 1] && r1 < acf[lag + 1]) continue;

    const lag2 = lag * 2;
    const lag3 = lag * 3;
    const r2 = lag2 <= acfMaxLag ? Math.max(0, acf[lag2]) : r1 * 0.5;
    const r3 = lag3 <= acfMaxLag ? Math.max(0, acf[lag3]) : r2 * 0.5;
    const comb = r1 + 0.35 * r2 + 0.15 * r3;

    const bpmAtLag = (60 * sr) / lag;
    const prior = tempoPrior(bpmAtLag, preferredBpm, sigmaOct);
    const score = comb * (0.45 + 0.55 * prior);

    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  if (bestLag < 0 || acf[bestLag] <= 0.05) {
    return { bpm: 0, confidence: 0, lag: 0 };
  }

  // Explicit octave disambiguation: check 2x BPM (half lag) and 0.5x BPM (double lag).
  const halfCenter = Math.round(bestLag * 0.5);
  if (halfCenter >= searchMin && halfCenter <= searchMax) {
    let peakHalf = halfCenter;
    for (let l = Math.max(searchMin, halfCenter - 1); l <= Math.min(searchMax, halfCenter + 1); l++) {
      if (acf[l] > acf[peakHalf]) peakHalf = l;
    }
    const pHalf = tempoPrior((60 * sr) / peakHalf, preferredBpm, sigmaOct);
    const pBest = tempoPrior((60 * sr) / bestLag, preferredBpm, sigmaOct);
    if (acf[peakHalf] >= acf[bestLag] * 0.78 && pHalf >= pBest * 0.82) {
      bestLag = peakHalf;
    }
  }

  const doubleCenter = bestLag * 2;
  if (doubleCenter >= searchMin && doubleCenter <= searchMax) {
    let peakDouble = doubleCenter;
    for (let l = Math.max(searchMin, doubleCenter - 1); l <= Math.min(searchMax, doubleCenter + 1); l++) {
      if (acf[l] > acf[peakDouble]) peakDouble = l;
    }
    const pDouble = tempoPrior((60 * sr) / peakDouble, preferredBpm, sigmaOct);
    const pBest = tempoPrior((60 * sr) / bestLag, preferredBpm, sigmaOct);
    if (acf[peakDouble] > acf[bestLag] * 1.35 && pDouble >= pBest * 0.9) {
      bestLag = peakDouble;
    }
  }

  // Parabolic peak interpolation around bestLag on the raw autocorrelation curve.
  let refinedLag = bestLag;
  if (bestLag > acfMinLag && bestLag < acfMaxLag) {
    const y0 = acf[bestLag - 1];
    const y1 = acf[bestLag];
    const y2 = acf[bestLag + 1];
    if (y1 >= y0 && y1 >= y2) {
      const denom = y0 - 2 * y1 + y2;
      if (Math.abs(denom) > 1e-12) {
        const delta = clamp(0.5 * (y0 - y2) / denom, -0.5, 0.5);
        refinedLag = bestLag + delta;
      }
    }
  }

  const bpm = clamp((60 * sr) / refinedLag, minBpm, maxBpm);

  // Peak-to-background prominence for confidence in [0, 1].
  let bgSum = 0;
  let bgCount = 0;
  for (let lag = searchMin; lag <= searchMax; lag++) {
    if (Math.abs(lag - bestLag) <= 2) continue;
    bgSum += Math.max(0, acf[lag]);
    bgCount++;
  }
  const bgMean = bgCount > 0 ? bgSum / bgCount : 0;
  const peakVal = Math.max(0, acf[bestLag]);
  const prominence = Math.max(0, peakVal - bgMean) / Math.max(0.15, 1 - bgMean);
  const lengthFactor = clamp((n / sr - 1.2) / 1.8, 0.45, 1);
  const confidence = clamp(prominence * clamp(peakVal / 0.30, 0, 1) * lengthFactor, 0, 1);

  return { bpm, confidence, lag: refinedLag };
}

/**
 * Creates a stateful Auto-VJ BPM tracker, drop detector, and choreography engine.
 */
export function makeAutoVj() {
  // Pre-allocated DSP buffers (zero typed-array allocation in hot loop).
  const fluxRing = new Float32Array(RING_SIZE);
  const orderedFlux = new Float32Array(RING_SIZE);
  const estScratch = {
    centered: new Float32Array(RING_SIZE),
    acf: new Float32Array(RING_SIZE)
  };
  const prevSpectrum = new Float32Array(MAX_SPECTRUM_BINS);
  const prevBands = new Float32Array(MAX_SPECTRUM_BINS);
  const tapIntervals = new Float64Array(MAX_TAP_INTERVALS);
  const tapSort = new Float64Array(MAX_TAP_INTERVALS);

  let ringHead = 0;
  let ringFilled = 0;
  let ticksSinceEstimate = 0;
  let tickAccum = 0;
  let pendingFlux = 0;
  let specFluxAccum = 0;
  let hasSpecFlux = false;
  let prevSpectrumLen = 0;
  let prevBandsLen = 0;

  let prevBass = 0;
  let prevMid = 0;
  let prevHigh = 0;

  // Running flux statistics for onset/PLL gating.
  let fluxEma = 0;
  let fluxVarEma = 0;

  // Tempo & phase-locked beat clock state.
  let bpm = PREFERRED_BPM;
  let bpmAcquired = false;
  let confidence = 0;
  let beatPhase = 0;
  let beatIndex = 0;
  let barIndex = 0;
  let isBeat = false;
  let pendingManualBeat = false;
  let shiftStreak = 0;
  let manualShiftStreak = 0;

  // Tap Tempo state.
  let tapCount = 0;
  let tapWriteIdx = 0;
  let lastTapMs = 0;
  let lockedManual = false;

  // Energy envelope & drop detector state.
  let shortMeanSq = 0;
  let shortRms = 0;
  let longEma = 0;
  let longEmaInitialized = false;
  let peakEnv = 0;
  let fastEnv = 0;
  let breakdownSec = 0;
  let breakdownFloor = 0;
  let breakdownArmed = false;
  let breakdownGraceSec = 0;
  let dropCooldown = 0;
  let isDrop = false;
  let energy = 0;

  // Choreography state.
  let beatEnv = 0;
  let dropEnv = 0;
  let phaseDrift = 0;
  let paletteIdx = 0;
  let symmetryIdx = 0;
  let lookIdx = 0;
  let lastDropBar = -100;
  let lastPaletteBar = -1;
  let lastSymmetryBar = -1;
  let lastLookBar = -1;
  let nextChangeBars = 8;
  let lastNowMs = NaN;
  let clockMs = 0;

  function reset() {
    fluxRing.fill(0);
    orderedFlux.fill(0);
    prevSpectrum.fill(0);
    prevBands.fill(0);
    tapIntervals.fill(0);
    ringHead = 0;
    ringFilled = 0;
    ticksSinceEstimate = 0;
    tickAccum = 0;
    pendingFlux = 0;
    specFluxAccum = 0;
    hasSpecFlux = false;
    prevSpectrumLen = 0;
    prevBandsLen = 0;

    prevBass = 0;
    prevMid = 0;
    prevHigh = 0;
    fluxEma = 0;
    fluxVarEma = 0;

    bpm = PREFERRED_BPM;
    bpmAcquired = false;
    confidence = 0;
    beatPhase = 0;
    beatIndex = 0;
    barIndex = 0;
    isBeat = false;
    pendingManualBeat = false;
    shiftStreak = 0;
    manualShiftStreak = 0;

    tapCount = 0;
    tapWriteIdx = 0;
    lastTapMs = 0;
    lockedManual = false;

    shortMeanSq = 0;
    shortRms = 0;
    longEma = 0;
    longEmaInitialized = false;
    peakEnv = 0;
    fastEnv = 0;
    breakdownSec = 0;
    breakdownFloor = 0;
    breakdownArmed = false;
    breakdownGraceSec = 0;
    dropCooldown = 0;
    isDrop = false;
    energy = 0;

    beatEnv = 0;
    dropEnv = 0;
    phaseDrift = 0;
    paletteIdx = 0;
    symmetryIdx = 0;
    lookIdx = 0;
    lastDropBar = -100;
    lastPaletteBar = -1;
    lastSymmetryBar = -1;
    lastLookBar = -1;
    nextChangeBars = 8;
    lastNowMs = NaN;
    clockMs = 0;
  }

  /**
   * Optional full-spectrum input from AnalyserNode.getByteFrequencyData(bins)
   * or normalized Float32Array spectrum. Accumulates 3-band weighted half-wave
   * rectified spectral flux (sub-bass 30-110 Hz, perc 110-400 Hz, highs 2-10 kHz).
   */
  function feedSpectrum(freqBytes, sampleRate = 48000, fftSize = 4096) {
    if (!freqBytes || !freqBytes.length) return 0;
    const len = Math.min(freqBytes.length, MAX_SPECTRUM_BINS);
    const isBytes = freqBytes instanceof Uint8Array || freqBytes instanceof Uint8ClampedArray;
    const scale = isBytes ? 1 / 255 : 1;

    if (prevSpectrumLen !== len) {
      for (let i = 0; i < len; i++) {
        prevSpectrum[i] = freqBytes[i] * scale;
      }
      prevSpectrumLen = len;
      return 0;
    }

    let subSum = 0, subN = 0;
    let percSum = 0, percN = 0;
    let midSum = 0, midN = 0;
    let highSum = 0, highN = 0;

    if (len > 128 && sampleRate > 0 && fftSize > 0) {
      const hzPerBin = sampleRate / fftSize;
      const i30 = Math.max(1, Math.floor(30 / hzPerBin));
      const i110 = Math.min(len - 1, Math.ceil(110 / hzPerBin));
      const i400 = Math.min(len - 1, Math.ceil(400 / hzPerBin));
      const i2k = Math.min(len - 1, Math.floor(2000 / hzPerBin));
      const i10k = Math.min(len - 1, Math.ceil(10000 / hzPerBin));

      for (let i = 0; i < len; i++) {
        const mag = freqBytes[i] * scale;
        const diff = mag - prevSpectrum[i];
        prevSpectrum[i] = mag;
        if (diff <= 0) continue;
        if (i >= i30 && i <= i110) { subSum += diff; subN++; }
        else if (i > i110 && i <= i400) { percSum += diff; percN++; }
        else if (i > i400 && i < i2k) { midSum += diff; midN++; }
        else if (i >= i2k && i <= i10k) { highSum += diff; highN++; }
      }
      subN = Math.max(1, i110 - i30 + 1);
      percN = Math.max(1, i400 - i110);
      midN = Math.max(1, i2k - i400);
      highN = Math.max(1, i10k - i2k + 1);
    } else {
      // Compact / log-spaced band array fallback.
      const b1 = Math.max(1, Math.floor(len * 0.25));
      const b2 = Math.max(b1 + 1, Math.floor(len * 0.55));
      for (let i = 0; i < len; i++) {
        const mag = freqBytes[i] * scale;
        const diff = mag - prevSpectrum[i];
        prevSpectrum[i] = mag;
        if (diff <= 0) continue;
        if (i < b1) { subSum += diff; }
        else if (i < b2) { percSum += diff; }
        else { highSum += diff; }
      }
      subN = b1;
      percN = Math.max(1, b2 - b1);
      midN = 1;
      highN = Math.max(1, len - b2);
    }

    const flux =
      1.8 * (subSum / subN) +
      1.3 * (percSum / percN) +
      0.45 * (midSum / midN) +
      0.7 * (highSum / highN);

    if (flux > specFluxAccum) specFluxAccum = flux;
    hasSpecFlux = true;
    return flux;
  }

  function computeBandsFlux(bands) {
    const len = Math.min(bands.length, MAX_SPECTRUM_BINS);
    if (len === 0) return 0;
    const isBytes = bands instanceof Uint8Array || bands instanceof Uint8ClampedArray;
    const scale = isBytes ? 1 / 255 : 1;

    if (prevBandsLen !== len) {
      for (let i = 0; i < len; i++) prevBands[i] = bands[i] * scale;
      prevBandsLen = len;
      return 0;
    }

    const b1 = Math.max(1, Math.floor(len * 0.25));
    const b2 = Math.max(b1 + 1, Math.floor(len * 0.6));
    let lowSum = 0, midSum = 0, highSum = 0;
    for (let i = 0; i < len; i++) {
      const val = bands[i] * scale;
      const diff = val - prevBands[i];
      prevBands[i] = val;
      if (diff <= 0) continue;
      if (i < b1) lowSum += diff;
      else if (i < b2) midSum += diff;
      else highSum += diff;
    }
    return (
      1.8 * (lowSum / b1) +
      1.2 * (midSum / Math.max(1, b2 - b1)) +
      0.7 * (highSum / Math.max(1, len - b2))
    );
  }

  function pushFluxTick(value) {
    fluxRing[ringHead] = value;
    ringHead = (ringHead + 1) % RING_SIZE;
    if (ringFilled < RING_SIZE) ringFilled++;
    ticksSinceEstimate++;
  }

  function copyRingOldestFirst() {
    const count = ringFilled;
    const start = ringFilled < RING_SIZE ? 0 : ringHead;
    for (let i = 0; i < count; i++) {
      orderedFlux[i] = fluxRing[(start + i) % RING_SIZE];
    }
    return count;
  }

  // Align beatPhase to the dominant pulse grid in the ring buffer on initial lock.
  function estimatePhaseFromRing(periodSamples, count) {
    if (periodSamples < 4 || count < periodSamples * 2) return beatPhase;
    const steps = Math.max(8, Math.round(periodSamples));
    const beatsToCheck = Math.min(6, Math.floor(count / periodSamples));
    let bestStep = 0;
    let bestSum = -1;
    for (let s = 0; s < steps; s++) {
      let acc = 0;
      for (let k = 0; k < beatsToCheck; k++) {
        const idx = Math.round(count - 1 - s - k * periodSamples);
        if (idx >= 0 && idx < count) {
          acc += orderedFlux[idx];
        }
      }
      if (acc > bestSum) {
        bestSum = acc;
        bestStep = s;
      }
    }
    // bestStep samples have elapsed since the most recent beat peak.
    return ((bestStep / periodSamples) % 1 + 1) % 1;
  }

  function runBpmEstimator() {
    if (ringFilled < 108) return; // Need ~1.8 s of flux history
    const count = copyRingOldestFirst();
    const est = estimateBpmFromOnsets(orderedFlux, SAMPLE_RATE_HZ, {
      length: count,
      minBpm: MIN_BPM,
      maxBpm: MAX_BPM,
      preferredBpm: PREFERRED_BPM,
      sigmaOctaves: TEMPO_PRIOR_SIGMA_OCT,
      scratch: estScratch
    });

    if (est.bpm <= 0 || est.confidence < 0.12) {
      if (!lockedManual) {
        confidence *= 0.88;
      }
      shiftStreak = 0;
      return;
    }

    if (lockedManual) {
      // Hold manual Tap Tempo unless the music clearly shifts to a different BPM.
      const relDiff = Math.abs(est.bpm - bpm) / Math.max(1, bpm);
      if (est.confidence >= 0.55 && relDiff > 0.08) {
        manualShiftStreak++;
        if (manualShiftStreak >= 12) {
          lockedManual = false;
          manualShiftStreak = 0;
          bpm = est.bpm;
          confidence = est.confidence;
        }
      } else {
        manualShiftStreak = 0;
      }
      return;
    }

    if (!bpmAcquired && est.confidence >= 0.25) {
      bpm = est.bpm;
      confidence = est.confidence;
      bpmAcquired = true;
      beatPhase = estimatePhaseFromRing(est.lag, count);
      shiftStreak = 0;
      return;
    }

    const diff = Math.abs(est.bpm - bpm);
    if (diff > 6 && est.confidence >= 0.45) {
      shiftStreak++;
      if (shiftStreak >= 3) {
        // Confirmed tempo shift: follow decisively.
        const alpha = clamp(0.45 * est.confidence, 0.2, 0.65);
        bpm += (est.bpm - bpm) * alpha;
        if (shiftStreak >= 5) {
          bpm = est.bpm;
          shiftStreak = 0;
        }
      }
    } else {
      shiftStreak = 0;
      const alpha = clamp((bpmAcquired ? 0.22 : 0.55) * (0.35 + 0.65 * est.confidence), 0.08, 0.55);
      bpm += (est.bpm - bpm) * alpha;
    }

    confidence += (est.confidence - confidence) * 0.35;
    bpm = clamp(bpm, MIN_BPM, MAX_BPM);
  }

  /**
   * Manual Tap Tempo: rolling median of the last 4–6 tap intervals clamped to
   * [60, 190] BPM. Immediately locks beat phase and overrides auto-BPM until
   * the music shifts decisively or reset() is called.
   */
  function tap(nowMs) {
    const t = Number.isFinite(nowMs)
      ? nowMs
      : (typeof performance !== "undefined" ? performance.now() : Date.now());

    if (lastTapMs > 0) {
      const interval = t - lastTapMs;
      if (interval > TAP_TIMEOUT_MS) {
        tapCount = 0;
        tapWriteIdx = 0;
      } else if (interval >= 200 && interval <= 2000) {
        tapIntervals[tapWriteIdx] = interval;
        tapWriteIdx = (tapWriteIdx + 1) % MAX_TAP_INTERVALS;
        if (tapCount < MAX_TAP_INTERVALS) tapCount++;

        for (let i = 0; i < tapCount; i++) tapSort[i] = tapIntervals[i];
        // Insertion sort on <= 6 elements (zero allocation).
        for (let i = 1; i < tapCount; i++) {
          const key = tapSort[i];
          let j = i - 1;
          while (j >= 0 && tapSort[j] > key) {
            tapSort[j + 1] = tapSort[j];
            j--;
          }
          tapSort[j + 1] = key;
        }
        const mid = tapCount >> 1;
        const medianMs = (tapCount & 1) === 1
          ? tapSort[mid]
          : 0.5 * (tapSort[mid - 1] + tapSort[mid]);

        bpm = clamp(60000 / medianMs, TAP_MIN_BPM, TAP_MAX_BPM);
        confidence = 1;
        bpmAcquired = true;
        lockedManual = true;
        manualShiftStreak = 0;
      }
    }

    lastTapMs = t;
    // Immediately lock beat phase to the tap.
    beatPhase = 0;
    beatIndex++;
    barIndex = Math.floor(beatIndex / 4);
    isBeat = true;
    pendingManualBeat = true;
    beatEnv = 1;

    return getState();
  }

  function computeNextChangeBars(paletteBars, symmetryBars, lookBars, autoPalette, autoSymmetry, autoScene) {
    let minRem = Infinity;
    if (autoPalette && paletteBars > 0) {
      minRem = Math.min(minRem, paletteBars - (barIndex % paletteBars));
    }
    if (autoSymmetry && symmetryBars > 0) {
      minRem = Math.min(minRem, symmetryBars - (barIndex % symmetryBars));
    }
    if (autoScene && lookBars > 0) {
      minRem = Math.min(minRem, lookBars - (barIndex % lookBars));
    }
    if (!Number.isFinite(minRem)) {
      const fallback = paletteBars > 0 ? paletteBars : 8;
      minRem = fallback - (barIndex % fallback);
    }
    return Math.max(1, Math.round(minRem));
  }

  function getState() {
    return {
      bpm: Math.round(bpm * 10) / 10,
      confidence: Math.round(confidence * 1000) / 1000,
      phase: beatPhase,
      beatIndex,
      barIndex,
      isBeat,
      isDrop,
      energy,
      nextChangeBars,
      lockedManual
    };
  }

  /**
   * Advance the Auto-VJ DSP and choreography engine by one frame.
   *
   * @param {object|null} sound `{ active, bass, mid, high, level?, onset, bands? }`
   * @param {number} dt Frame delta in seconds.
   * @param {number} [nowMs] Monotonic timestamp in ms.
   * @param {object} [opts] Choreography options.
   */
  function update(sound, dt, nowMs, opts = null) {
    let stepDt = dt;
    if (!Number.isFinite(stepDt) || stepDt < 0) {
      stepDt = Number.isFinite(nowMs) && Number.isFinite(lastNowMs)
        ? Math.max(0, (nowMs - lastNowMs) / 1000)
        : 0;
    }
    stepDt = clamp(stepDt, 0, 0.1);
    if (Number.isFinite(nowMs)) {
      lastNowMs = nowMs;
      clockMs = nowMs;
    } else {
      clockMs += stepDt * 1000;
    }

    const enabled = Boolean(opts?.enabled);
    const intensity = clamp(Number.isFinite(opts?.intensity) ? opts.intensity : 1, 0, 3);
    const mode = opts?.mode ?? "choreo";
    const autoScene = opts?.autoScene !== undefined ? Boolean(opts.autoScene) : true;
    const autoPalette = opts?.autoPalette !== undefined ? Boolean(opts.autoPalette) : true;
    const autoSymmetry = opts?.autoSymmetry !== undefined ? Boolean(opts.autoSymmetry) : true;
    const autoBursts = opts?.autoBursts !== undefined ? Boolean(opts.autoBursts) : true;

    const cadence = Number.isFinite(opts?.cadenceBars) && opts.cadenceBars >= 1
      ? Math.round(opts.cadenceBars)
      : null;
    const paletteBars = Math.max(1, Math.round(opts?.paletteBars ?? cadence ?? 8));
    const symmetryBars = Math.max(1, Math.round(opts?.symmetryBars ?? cadence ?? 8));
    const lookBars = Math.max(1, Math.round(opts?.lookBars ?? (cadence ? cadence * 2 : 16)));

    isBeat = pendingManualBeat;
    pendingManualBeat = false;
    isDrop = false;

    const active = Boolean(sound && sound.active);

    if (!active) {
      // Smoothly relax envelopes when silent/inactive.
      if (stepDt > 0) {
        const relax = Math.exp(-stepDt * 4);
        beatEnv *= relax;
        dropEnv *= Math.exp(-stepDt * 2);
        energy *= relax;
        shortMeanSq *= relax;
        shortRms = Math.sqrt(shortMeanSq);
        peakEnv *= relax;
        fastEnv *= relax;
        if (dropCooldown > 0) dropCooldown = Math.max(0, dropCooldown - stepDt);
      }
      nextChangeBars = computeNextChangeBars(paletteBars, symmetryBars, lookBars, autoPalette, autoSymmetry, autoScene);
      return {
        overrides: null,
        burst: null,
        switchLook: null,
        switchPalette: null,
        switchSymmetry: null,
        state: getState()
      };
    }

    const bass = clamp(Number.isFinite(sound.bass) ? sound.bass : 0, 0, 2);
    const mid = clamp(Number.isFinite(sound.mid) ? sound.mid : 0, 0, 2);
    const high = clamp(Number.isFinite(sound.high) ? sound.high : 0, 0, 2);
    const onset = Boolean(sound.onset);
    const instantEnergy = clamp(
      Number.isFinite(sound.level) ? sound.level : (0.5 * bass + 0.35 * mid + 0.15 * high),
      0,
      2
    );

    // 1. Compute half-wave rectified spectral flux.
    let frameFlux = 0;
    const dBass = Math.max(0, bass - prevBass);
    const dMid = Math.max(0, mid - prevMid);
    const dHigh = Math.max(0, high - prevHigh);
    const band3Flux = 1.8 * dBass + 1.1 * dMid + 0.65 * dHigh;

    if (hasSpecFlux) {
      frameFlux = specFluxAccum;
      specFluxAccum = 0;
      hasSpecFlux = false;
    } else if (sound.bands && sound.bands.length > 0) {
      frameFlux = computeBandsFlux(sound.bands);
    } else {
      frameFlux = band3Flux;
    }

    // Support onset-flagged signals even if band levels stay steady.
    if (onset) {
      frameFlux = Math.max(frameFlux, 0.55) + 0.25 * bass;
    }

    if (stepDt > 0) {
      prevBass = bass;
      prevMid = mid;
      prevHigh = high;
    }

    if (frameFlux > pendingFlux) pendingFlux = frameFlux;

    // 2. Resample flux onto fixed 60 Hz ring buffer & run autocorrelation estimator.
    if (stepDt > 0) {
      tickAccum += stepDt;
      let firstTick = true;
      while (tickAccum + TICK_EPS >= TICK_DT) {
        tickAccum = Math.max(0, tickAccum - TICK_DT);
        const sampleFlux = firstTick ? pendingFlux : 0;
        firstTick = false;
        pushFluxTick(sampleFlux);
        fluxEma += (sampleFlux - fluxEma) * 0.04;
        const dev = sampleFlux - fluxEma;
        fluxVarEma += (dev * dev - fluxVarEma) * 0.04;
      }
      if (!firstTick) pendingFlux = 0;

      if (ticksSinceEstimate >= 15 && ringFilled >= 108) {
        ticksSinceEstimate = 0;
        runBpmEstimator();
      }
    }

    // 3. Phase-locked beat clock.
    if (stepDt > 0) {
      const prevPhase = beatPhase;
      beatPhase += stepDt * (bpm / 60);

      // Gentle PLL pull toward salient onset peaks when auto-tracking.
      const fluxStd = Math.sqrt(Math.max(0, fluxVarEma));
      const strongOnset = onset || (frameFlux > fluxEma + 1.8 * fluxStd && frameFlux > 0.12);
      if (strongOnset && !lockedManual && bpmAcquired && beatPhase < 1) {
        const err = beatPhase < 0.5 ? -beatPhase : 1 - beatPhase;
        if (Math.abs(err) < 0.22) {
          const pull = 0.16 * (0.4 + 0.6 * confidence);
          const nudged = beatPhase + err * pull;
          beatPhase = beatPhase < 0.5 ? Math.max(0, nudged) : nudged;
        }
      }

      if (beatPhase >= 1) {
        const wraps = Math.floor(beatPhase);
        beatPhase -= wraps;
        beatIndex += wraps;
        barIndex = Math.floor(beatIndex / 4);
        isBeat = true;
      } else if (prevPhase > beatPhase) {
        beatIndex++;
        barIndex = Math.floor(beatIndex / 4);
        isBeat = true;
      }
    }

    // 4. Energy envelope (0.5 s short-term RMS vs 8 s long-term EMA) & drop detector.
    if (stepDt > 0) {
      if (dropCooldown > 0) dropCooldown = Math.max(0, dropCooldown - stepDt);

      const aShort = 1 - Math.exp(-stepDt / SHORT_RMS_TAU_SEC);
      shortMeanSq += (instantEnergy * instantEnergy - shortMeanSq) * aShort;
      shortRms = Math.sqrt(Math.max(0, shortMeanSq));

      const aFast = 1 - Math.exp(-stepDt / FAST_ENV_TAU_SEC);
      fastEnv += (Math.max(instantEnergy, bass * 0.85) - fastEnv) * aFast;

      // Peak-hold envelope prevents steady pulse trains from looking like breakdowns.
      const peakDecay = Math.exp(-stepDt / PEAK_RELEASE_TAU_SEC);
      peakEnv = Math.max(instantEnergy, bass * 0.9, peakEnv * peakDecay);

      if (!longEmaInitialized) {
        longEma = shortRms;
        longEmaInitialized = true;
      } else {
        // Warm up faster in first second, then settle to 8 s EMA.
        const tauLong = ringFilled < SAMPLE_RATE_HZ ? 0.6 : LONG_EMA_TAU_SEC;
        const aLong = 1 - Math.exp(-stepDt / tauLong);
        longEma += (shortRms - longEma) * aLong;
      }

      energy = clamp(0.6 * shortRms + 0.4 * fastEnv, 0, 1.5);

      // Breakdown detection: sustained quiet passage (either -6 dB below long EMA
      // or sustained low absolute energy with no recent high peaks).
      const relQuiet = longEma > 0.18 && shortRms < longEma * 0.52 && peakEnv < longEma * 0.95;
      const absQuiet = shortRms < 0.14 && peakEnv < 0.22;

      if (relQuiet || absQuiet) {
        breakdownSec += stepDt;
        const floorSample = Math.max(shortRms, instantEnergy);
        breakdownFloor = breakdownSec <= stepDt * 1.5
          ? floorSample
          : Math.min(breakdownFloor, floorSample * 0.5 + breakdownFloor * 0.5);
        if (breakdownSec >= BREAKDOWN_MIN_SEC) {
          breakdownArmed = true;
          breakdownGraceSec = BREAKDOWN_GRACE_SEC;
        }
      } else {
        if (breakdownArmed) {
          breakdownGraceSec -= stepDt;
          if (breakdownGraceSec <= 0) {
            breakdownArmed = false;
            breakdownSec = 0;
          }
        } else {
          breakdownSec = Math.max(0, breakdownSec - stepDt * 2);
        }
      }

      // Drop surge: after an armed breakdown, detect a rapid bass/energy/flux slam.
      if (breakdownArmed && dropCooldown <= 0) {
        const floorRef = Math.max(0.04, breakdownFloor);
        const surgeEnergy = Math.max(instantEnergy, fastEnv);
        const dbRatio = surgeEnergy / floorRef; // >= 2.24 corresponds to >= +7 dB
        const bassSurge = bass >= 0.35 && (dBass >= 0.18 || bass >= floorRef * 2.2);
        const fluxSurge = frameFlux >= 0.22 || onset || surgeEnergy >= Math.max(0.30, longEma * 1.35);

        if (surgeEnergy >= 0.28 && dbRatio >= 2.25 && bassSurge && fluxSurge) {
          isDrop = true;
          breakdownArmed = false;
          breakdownSec = 0;
          breakdownGraceSec = 0;
          dropCooldown = DROP_COOLDOWN_SEC;
          lastDropBar = barIndex;
        }
      }
    }

    // 5. Update beat & drop smoothing envelopes.
    if (stepDt > 0) {
      beatEnv *= Math.exp(-stepDt * 7.5);
      dropEnv *= Math.exp(-stepDt * 1.4);
      phaseDrift = (phaseDrift + stepDt * (16 + 42 * energy) * intensity) % 360;
    }

    const beatInBar = beatIndex % 4;
    if (isBeat) {
      const target = beatInBar === 0 ? 1.0 : clamp(0.55 + 0.45 * Math.max(bass, energy), 0.45, 0.95);
      if (target > beatEnv) beatEnv = target;
      if (beatInBar === 0) {
        phaseDrift = (phaseDrift + 12 * intensity) % 360;
      }
    }
    if (isDrop) {
      dropEnv = 1.0;
      beatEnv = 1.0;
    }

    nextChangeBars = computeNextChangeBars(paletteBars, symmetryBars, lookBars, autoPalette, autoSymmetry, autoScene);

    if (!enabled) {
      return {
        overrides: null,
        burst: null,
        switchLook: null,
        switchPalette: null,
        switchSymmetry: null,
        state: getState()
      };
    }

    // 6. Choreography outputs when enabled.
    const modeScale = mode === "subtle" || mode === "ambient"
      ? 0.55
      : mode === "intense" || mode === "rave" || mode === "drop"
        ? 1.45
        : 1.0;
    const eff = intensity * modeScale;

    const base = opts?.config ?? null;
    const baseCurl = Number.isFinite(base?.curl) ? base.curl : 6;
    const baseFlow = Number.isFinite(base?.flow) ? base.flow : 1;
    const baseBloom = Number.isFinite(base?.bloom) ? base.bloom : 1;
    const basePhase = Number.isFinite(base?.phase) ? base.phase : 0;
    const baseFringe = Number.isFinite(base?.fringe) ? base.fringe : 0;

    const beatPulse = Math.max(beatEnv, 0.3 * Math.pow(1 - beatPhase, 2) * energy);
    const overrides = {
      curl: clamp(baseCurl + eff * (10 * beatPulse + 16 * dropEnv + 5 * bass), 0, 50),
      phase: ((basePhase + phaseDrift + eff * (24 * beatPulse + 55 * dropEnv)) % 360 + 360) % 360,
      bloom: clamp(baseBloom * (1 + eff * (0.4 * beatPulse + 0.65 * dropEnv + 0.25 * bass)), 0, 2.5),
      flow: clamp(baseFlow * (1 + eff * (0.42 * beatPulse + 0.55 * dropEnv + 0.3 * mid)), 0, 2.5),
      fringe: clamp(baseFringe + eff * (0.32 * beatPulse + 0.85 * dropEnv), 0, 2)
    };

    // Bursts on drops and strong beats.
    let burst = null;
    if (autoBursts) {
      if (isDrop) {
        burst = {
          count: Math.round(clamp(10 + 6 * eff, 6, 20)),
          strength: Math.round(clamp((240 + 120 * bass) * (0.7 + 0.3 * eff), 140, 420))
        };
      } else if (isBeat && (beatInBar === 0 || bass > 0.45 || onset || energy > 0.4)) {
        const downbeatBoost = beatInBar === 0 ? 1.25 : 0.9;
        burst = {
          count: Math.round(clamp((2.5 + 3 * bass * eff) * downbeatBoost, 1, 10)),
          strength: Math.round(clamp((125 + 135 * bass) * downbeatBoost * (0.7 + 0.3 * eff), 80, 320))
        };
      }
    }

    const isDownbeat = isBeat && beatInBar === 0 && barIndex > 0;
    const recentDrop = barIndex - lastDropBar <= 1 && !isDrop;

    // Palette shift every 8 bars (or cadenceBars) or on drops.
    let switchPalette = null;
    if (autoPalette) {
      const scheduled = isDownbeat && barIndex % paletteBars === 0 && barIndex !== lastPaletteBar && !recentDrop;
      if (isDrop || scheduled) {
        paletteIdx = (paletteIdx + 1) % AUTO_VJ_PALETTES.length;
        switchPalette = AUTO_VJ_PALETTES[paletteIdx];
        lastPaletteBar = barIndex;
      }
    }

    // Symmetry cycling on phrase boundaries or kaleidoscopic jump on drops.
    let switchSymmetry = null;
    if (autoSymmetry) {
      const scheduled = isDownbeat && barIndex % symmetryBars === 0 && barIndex !== lastSymmetryBar && !recentDrop;
      if (isDrop) {
        const current = AUTO_VJ_SYMMETRIES[symmetryIdx];
        const nextSym = current === DROP_SYMMETRIES[0] ? DROP_SYMMETRIES[1] : DROP_SYMMETRIES[0];
        symmetryIdx = AUTO_VJ_SYMMETRIES.indexOf(nextSym);
        switchSymmetry = nextSym;
        lastSymmetryBar = barIndex;
      } else if (scheduled) {
        symmetryIdx = (symmetryIdx + 1) % AUTO_VJ_SYMMETRIES.length;
        switchSymmetry = AUTO_VJ_SYMMETRIES[symmetryIdx];
        lastSymmetryBar = barIndex;
      }
    }

    // Curated look transition every 16 bars or on major drops.
    let switchLook = null;
    if (autoScene) {
      const scheduled = isDownbeat && barIndex % lookBars === 0 && barIndex !== lastLookBar && !recentDrop;
      if (isDrop || scheduled) {
        lookIdx = (lookIdx + 1) % AUTO_VJ_LOOKS.length;
        switchLook = AUTO_VJ_LOOKS[lookIdx];
        lastLookBar = barIndex;
      }
    }

    return {
      overrides,
      burst,
      switchLook,
      switchPalette,
      switchSymmetry,
      state: getState()
    };
  }

  return {
    update,
    feedSpectrum,
    tap,
    reset,
    getState
  };
}
