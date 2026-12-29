/**
 * Heli Tach estimator — pure TypeScript, no platform dependencies.
 *
 * Idea: in an R44 with the clutch engaged, engine, main rotor and tail
 * rotor are gear-locked at fixed ratios. So there is only ONE unknown:
 * percent RPM. We fit that single parameter to the microphone spectrum by
 * scoring how well the harmonic combs of all three rotating systems
 * (main-rotor blade-pass, tail-rotor blade-pass, engine firing, engine
 * rotation) line up with peaks in the spectrum, jointly. All three gauges
 * are then derived from the fitted percent.
 *
 * This is an experimental backup aid only. It is NOT a substitute for the
 * installed tachometer. During start / clutch engagement / autorotation
 * the engine and rotor decouple and a single-percent fit is not valid;
 * expect low confidence then.
 */

export interface AircraftProfile {
  name: string;
  /** RPM of each system at 100% tachometer reading. */
  rpmAt100: { engine: number; mainRotor: number; tailRotor: number };
  /** Acoustic comb fundamentals (Hz) at 100%. */
  combs: Comb[];
}

export interface Comb {
  label: string;
  /** Fundamental frequency in Hz at 100% RPM. */
  fundamentalHz: number;
  /** Relative weight of this comb in the joint score. */
  weight: number;
  /** Highest harmonic frequency (Hz, at the candidate percent) to score. */
  maxHz: number;
}

/**
 * R44 constants.
 * Main 400 / engine 2665 at 100% are from the POH limits
 * (101% = 404 main, 102% = 408 main / 2718 engine).
 * Tail 2379 at 100% is DERIVED (614 fps tip speed at 102% over a
 * 4 ft 10 in rotor => 2427 rpm at 102%; also driveline x 31/27 tail box).
 * Verify tail RPM against the N129ES POH / maintenance manual.
 */
export const R44: AircraftProfile = {
  name: 'R44',
  rpmAt100: { engine: 2665, mainRotor: 400, tailRotor: 2379 },
  // v2 weights, tuned 2026-12-28 from the first real in-flight spectrum
  // (test/fixtures/r44-2026-12-28-1140.json; installed tach 102%, v1 read
  // 101.78% at confidence 0.53). In that spectrum the engine-firing
  // fundamental (~135.7 Hz, -64 dB) and 2nd harmonic (~271 Hz, -64 dB)
  // were the strongest peaks, tail blade-pass harmonics were strong
  // through ~7th, and main blade-pass / engine rotation were weak
  // (main also bin-limited at 48 kHz / 32768 FFT). So firing and tail
  // weights went up, main/rotation down — but not to zero: one spectrum
  // at one RPM/placement must not discard combs that may carry the fit
  // at other RPMs or placements, and they still help disambiguate.
  // Result on the fixture: 101.80%, confidence 0.64; synthetic and
  // knee-damped cases unchanged in accuracy. maxHz caps were left at
  // v1 values — extending the tail comb to 1100 Hz scored worse.
  combs: [
    // 2-blade main rotor: blade-pass = 2 * 400/60 = 13.333 Hz.
    // Dense comb, and phone mics roll off the fundamental; harmonics carry it.
    { label: 'main blade-pass', fundamentalHz: (2 * 400) / 60, weight: 0.25, maxHz: 420 },
    // Engine rotation: 2665/60 = 44.42 Hz.
    { label: 'engine rotation', fundamentalHz: 2665 / 60, weight: 0.25, maxHz: 450 },
    // 2-blade tail rotor: blade-pass = 2 * 2379/60 = 79.3 Hz.
    { label: 'tail blade-pass', fundamentalHz: (2 * 2379) / 60, weight: 1.2, maxHz: 850 },
    // IO-540, 6 cylinders, 4-stroke: 3 firings/rev => 3 * 2665/60 = 133.25 Hz.
    { label: 'engine firing', fundamentalHz: (3 * 2665) / 60, weight: 1.6, maxHz: 1200 },
  ],
};

export interface Estimate {
  /** Fitted percent RPM (e.g. 101.5). */
  percent: number;
  engineRpm: number;
  mainRotorRpm: number;
  tailRotorRpm: number;
  /** 0..1. Low means: do not trust the gauges. */
  confidence: number;
  /** Weighted mean dB above the local noise floor at comb harmonics. */
  scoreDb: number;
  /** Best score at least 2 percentage points away from the winner. */
  runnerUpDb: number;
}

export interface EstimatorOptions {
  profile?: AircraftProfile;
  minPercent?: number;
  maxPercent?: number;
  /** Previous fitted percent, for continuity/tracking once locked. */
  previousPercent?: number;
  /** Confidence of the previous estimate; prior only applies if locked. */
  previousConfidence?: number;
}

/**
 * Weight of a harmonic at frequency f. Decays with frequency so the fit
 * does not depend on high harmonics: on a knee, clothing/body shadowing
 * damps high frequencies first, and the low/mid harmonics must carry it.
 */
function harmonicWeight(comb: Comb, freqHz: number): number {
  return comb.weight / (1 + Math.pow(freqHz / 320, 1.4));
}

interface Harmonic {
  freqAt100: number;
  weight: number;
}

function buildHarmonics(profile: AircraftProfile): Harmonic[] {
  const out: Harmonic[] = [];
  for (const comb of profile.combs) {
    for (let k = 1; ; k++) {
      const f = comb.fundamentalHz * k;
      if (f > comb.maxHz) break;
      // Skip the very lowest fundamentals: phone mics + cabin rumble make
      // <25 Hz unreliable; their harmonics still contribute.
      if (f < 25) continue;
      out.push({ freqAt100: f, weight: harmonicWeight(comb, f) });
    }
  }
  return out;
}

/**
 * Noise-floor-normalized spectrum: dB minus a local median floor,
 * computed in log-frequency bands and interpolated. Peaks that stand
 * out from their neighborhood get positive values; broadband cabin
 * noise (which raises the whole floor) mostly cancels.
 */
export function normalizeSpectrum(
  db: Float32Array,
  sampleRate: number,
  fftSize: number,
): Float32Array {
  const binHz = sampleRate / fftSize;
  const out = new Float32Array(db.length);
  const bands = 28;
  const fLo = 15;
  const fHi = Math.min(2000, sampleRate / 2);
  const centers: number[] = [];
  const medians: number[] = [];
  for (let b = 0; b < bands; b++) {
    const f0 = fLo * Math.pow(fHi / fLo, b / bands);
    const f1 = fLo * Math.pow(fHi / fLo, (b + 1) / bands);
    const i0 = Math.max(1, Math.floor(f0 / binHz));
    const i1 = Math.min(db.length - 1, Math.ceil(f1 / binHz));
    if (i1 <= i0) continue;
    const slice = Array.from(db.subarray(i0, i1)).sort((a, b2) => a - b2);
    centers.push(Math.sqrt(f0 * f1));
    medians.push(slice[Math.floor(slice.length / 2)]);
  }
  for (let i = 0; i < db.length; i++) {
    const f = i * binHz;
    let floor: number;
    if (f <= centers[0]) floor = medians[0];
    else if (f >= centers[centers.length - 1]) floor = medians[medians.length - 1];
    else {
      let j = 0;
      while (j < centers.length - 2 && centers[j + 1] < f) j++;
      const t =
        (Math.log(f) - Math.log(centers[j])) /
        (Math.log(centers[j + 1]) - Math.log(centers[j]));
      floor = medians[j] * (1 - t) + medians[j + 1] * t;
    }
    out[i] = db[i] - floor;
  }
  return out;
}

/** Interpolated value of a spectrum (indexed by bin) at a frequency. */
function valueAt(norm: Float32Array, binHz: number, freqHz: number): number {
  const x = freqHz / binHz;
  const i = Math.floor(x);
  if (i < 1 || i >= norm.length - 1) return 0;
  const frac = x - i;
  // Hann-window leakage spreads a peak over a few bins; taking a small
  // local max makes the score tolerant of sub-bin frequency error
  // without letting distant peaks count.
  const a = norm[i - 1];
  const b = norm[i] * (1 - frac) + norm[i + 1] * frac;
  const c = norm[i + 2] ?? norm[i + 1];
  return Math.max(b, 0.85 * a, 0.85 * c);
}

function scorePercent(
  norm: Float32Array,
  binHz: number,
  harmonics: Harmonic[],
  percent: number,
): number {
  let num = 0;
  let den = 0;
  const scale = percent / 100;
  for (const h of harmonics) {
    const f = h.freqAt100 * scale;
    // Clip each harmonic's contribution: one huge peak (e.g. a voice
    // formant or the low-RPM horn) must not dominate the joint fit.
    const v = Math.max(0, Math.min(24, valueAt(norm, binHz, f)));
    num += h.weight * v;
    den += h.weight;
  }
  return den > 0 ? num / den : 0;
}

/**
 * Fit percent RPM to a dB magnitude spectrum.
 * `db` is indexed by FFT bin (length fftSize/2, as from AnalyserNode
 * getFloatFrequencyData or from spectrumDbFromPcm below).
 */
export function estimateFromSpectrum(
  db: Float32Array,
  sampleRate: number,
  fftSize: number,
  options: EstimatorOptions = {},
): Estimate {
  const profile = options.profile ?? R44;
  const minP = options.minPercent ?? 55;
  const maxP = options.maxPercent ?? 115;
  const binHz = sampleRate / fftSize;
  const norm = normalizeSpectrum(db, sampleRate, fftSize);
  const harmonics = buildHarmonics(profile);

  const prior =
    options.previousPercent !== undefined &&
    (options.previousConfidence ?? 0) > 0.5
      ? options.previousPercent
      : undefined;
  const priorBonus = (p: number) =>
    prior === undefined ? 0 : 1.6 * Math.exp(-Math.pow((p - prior) / 1.6, 2));

  // Coarse search.
  const step = 0.1;
  let bestP = minP;
  let bestScore = -Infinity;
  const coarse: { p: number; s: number }[] = [];
  for (let p = minP; p <= maxP + 1e-9; p += step) {
    const s = scorePercent(norm, binHz, harmonics, p) + priorBonus(p);
    coarse.push({ p, s });
    if (s > bestScore) {
      bestScore = s;
      bestP = p;
    }
  }

  // Golden-section refinement on the raw score (no prior, so tracking
  // cannot bias the reported value) around the coarse winner.
  let lo = Math.max(minP, bestP - step);
  let hi = Math.min(maxP, bestP + step);
  const invPhi = (Math.sqrt(5) - 1) / 2;
  let x1 = hi - invPhi * (hi - lo);
  let x2 = lo + invPhi * (hi - lo);
  let f1 = scorePercent(norm, binHz, harmonics, x1);
  let f2 = scorePercent(norm, binHz, harmonics, x2);
  for (let iter = 0; iter < 40 && hi - lo > 0.005; iter++) {
    if (f1 < f2) {
      lo = x1; x1 = x2; f1 = f2;
      x2 = lo + invPhi * (hi - lo);
      f2 = scorePercent(norm, binHz, harmonics, x2);
    } else {
      hi = x2; x2 = x1; f2 = f1;
      x1 = hi - invPhi * (hi - lo);
      f1 = scorePercent(norm, binHz, harmonics, x1);
    }
  }
  const percent = (lo + hi) / 2;
  const scoreDb = scorePercent(norm, binHz, harmonics, percent);

  let runnerUpDb = 0;
  for (const c of coarse) {
    if (Math.abs(c.p - percent) >= 2 && c.s > runnerUpDb) runnerUpDb = c.s;
  }

  // Confidence: absolute peak prominence plus margin over the best
  // far-away alternative. Pure noise gives scoreDb ~2-4 and no margin.
  const prominence = 1 - Math.exp(-Math.max(0, scoreDb - 2.5) / 4);
  const margin = 1 - Math.exp(-Math.max(0, scoreDb - runnerUpDb) / 2);
  const confidence = Math.max(0, Math.min(1, prominence * (0.35 + 0.65 * margin)));

  const s = percent / 100;
  return {
    percent,
    engineRpm: profile.rpmAt100.engine * s,
    mainRotorRpm: profile.rpmAt100.mainRotor * s,
    tailRotorRpm: profile.rpmAt100.tailRotor * s,
    confidence,
    scoreDb,
    runnerUpDb,
  };
}

/** Iterative radix-2 FFT magnitude spectrum (dB), Hann windowed. */
export function spectrumDbFromPcm(pcm: Float32Array): Float32Array {
  const n = pcm.length;
  if (n < 2 || (n & (n - 1)) !== 0) {
    throw new Error(`PCM length must be a power of two, got ${n}`);
  }
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    re[i] = pcm[i] * w;
  }
  // Bit-reversal permutation.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1;
      let cwi = 0;
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j];
        const ui = im[i + j];
        const vr = re[i + j + len / 2] * cwr - im[i + j + len / 2] * cwi;
        const vi = re[i + j + len / 2] * cwi + im[i + j + len / 2] * cwr;
        re[i + j] = ur + vr;
        im[i + j] = ui + vi;
        re[i + j + len / 2] = ur - vr;
        im[i + j + len / 2] = ui - vi;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nwr;
      }
    }
  }
  const out = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    const mag = Math.sqrt(re[i] * re[i] + im[i] * im[i]) / (n / 4);
    out[i] = 20 * Math.log10(mag + 1e-12);
  }
  return out;
}

/**
 * Decimate PCM by an integer factor with a boxcar (moving-average)
 * low-pass. Good enough here: we only care about < ~1.2 kHz, and the
 * averaging also knocks down high-frequency cabin hiss.
 */
export function decimate(pcm: Float32Array, factor: number): Float32Array<ArrayBuffer> {
  if (factor <= 1) return new Float32Array(pcm);
  const out = new Float32Array(Math.floor(pcm.length / factor));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let j = 0; j < factor; j++) sum += pcm[i * factor + j];
    out[i] = sum / factor;
  }
  return out;
}

/** Convenience: estimate directly from a PCM window (power-of-two length). */
export function estimateFromPcm(
  pcm: Float32Array,
  sampleRate: number,
  options: EstimatorOptions = {},
): Estimate {
  const db = spectrumDbFromPcm(pcm);
  return estimateFromSpectrum(db, sampleRate, pcm.length, options);
}
