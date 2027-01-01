/**
 * Heli Tach estimator — pure TypeScript, no platform dependencies.
 *
 * Idea: in an R44 or R22 with the clutch engaged, engine, main rotor and tail
 * rotor are gear-locked at fixed ratios, so there is only ONE unknown:
 * percent RPM (the "married" fit, v1/v2). In autorotation (and during
 * start / clutch engagement) the engine and rotor decouple: the rotor
 * keeps turning at ~90-110% driven by airflow while the engine falls to
 * idle. v3 therefore ALSO fits rotor % and engine % separately
 * (rotor combs: main + tail blade-pass; engine combs: rotation +
 * firing) and decides married-vs-split from the data. Rotor % is the
 * primary reading — in an autorotation it is the one that matters.
 *
 * This is an experimental backup aid only. It is NOT a substitute for the
 * installed tachometer. First real autorotation spectrum (R22,
 * 2026-12-31) is a regression fixture; it exposed and fixed an
 * over-strict split gate (see decision comment in
 * estimateFromSpectrum). R22 governed flight validated same day.
 */

/** Tachometer marking ranges in percent RPM. Empty arrays / null mean
 *  "not encoded" (not documented for that profile) — the UI then falls
 *  back to caution coloring outside the green band. */
export interface RangeSet {
  green: [number, number] | null;
  yellow: [number, number][];
  red: [number, number][];
}

export interface AircraftProfile {
  /** Stable id used in logs/snapshots: 'r44' | 'r22-beta2'. */
  id: string;
  /** Display label, e.g. 'R44', 'R22 Beta II'. */
  label: string;
  /** RPM of each system at 100% tachometer reading. */
  rpmAt100: { engine: number; mainRotor: number; tailRotor: number };
  /** Engine firings per crankshaft revolution (4-stroke: cylinders / 2).
   *  R44 IO-540 6-cyl => 3; R22 O-360 4-cyl => 2. This sets the
   *  engine-firing comb fundamental. */
  firingsPerRev: number;
  /** Acoustic comb fundamentals (Hz) at 100%. */
  combs: Comb[];
  /** Tach marking ranges per system, for UI coloring. */
  ranges: { rotor: RangeSet; engine: RangeSet };
  /** Governed / normal operating band (percent), if documented. */
  governed: [number, number] | null;
  /** Estimator search bounds (percent). Engine searches lower because
   *  it idles well below rotor speed in autorotation. */
  search: { minPercent: number; maxPercent: number; engineMinPercent: number };
}

/**
 * Build the four acoustic combs for a profile. Weights and maxHz caps
 * are the v2 values tuned on the real R44 spectrum (see R44 below);
 * for the R22 they are ASSUMED to transfer until R22 flight data says
 * otherwise — comb amplitudes in a Beta II cabin are unmeasured.
 */
function makeCombs(
  rpmAt100: AircraftProfile['rpmAt100'],
  firingsPerRev: number,
): Comb[] {
  return [
    // 2-blade main rotor blade-pass. Dense comb, and phone mics roll
    // off the fundamental; harmonics carry it.
    { label: 'main blade-pass', system: 'rotor', fundamentalHz: (2 * rpmAt100.mainRotor) / 60, weight: 0.25, maxHz: 420 },
    { label: 'engine rotation', system: 'engine', fundamentalHz: rpmAt100.engine / 60, weight: 0.25, maxHz: 450 },
    // 2-blade tail rotor blade-pass.
    { label: 'tail blade-pass', system: 'rotor', fundamentalHz: (2 * rpmAt100.tailRotor) / 60, weight: 1.2, maxHz: 850 },
    { label: 'engine firing', system: 'engine', fundamentalHz: (firingsPerRev * rpmAt100.engine) / 60, weight: 1.6, maxHz: 1200 },
  ];
}

export interface Comb {
  label: string;
  /** Which rotating system drives this comb. Rotor and engine decouple
   *  in autorotation, so v3 fits the two systems separately. */
  system: 'rotor' | 'engine';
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
 *
 * Comb weights: v2 values tuned 2026-12-28 from the first real
 * in-flight spectrum (test/fixtures/r44-2026-12-28-1140.json; installed
 * tach 102%, v1 read 101.78% at confidence 0.53). In that spectrum the
 * engine-firing fundamental (~135.7 Hz, -64 dB) and 2nd harmonic
 * (~271 Hz, -64 dB) were the strongest peaks, tail blade-pass harmonics
 * were strong through ~7th, and main blade-pass / engine rotation were
 * weak (main also bin-limited at 48 kHz / 32768 FFT). So firing and
 * tail weights went up, main/rotation down — but not to zero: one
 * spectrum at one RPM/placement must not discard combs that may carry
 * the fit at other RPMs or placements. Result on the fixture: 101.80%,
 * confidence 0.64. maxHz caps left at v1 values — extending the tail
 * comb to 1100 Hz scored worse.
 *
 * Ranges: only the governed band 101-102% is documented in this repo
 * (SPEC.md / flight data); full R44 tach markings are NOT encoded here
 * rather than guessed. `green` below is the display band the UI has
 * always used (100.5-102.5), preserved exactly — it is a display
 * convention, not a POH tach marking.
 */
export const R44: AircraftProfile = {
  id: 'r44',
  label: 'R44',
  rpmAt100: { engine: 2665, mainRotor: 400, tailRotor: 2379 },
  firingsPerRev: 3, // IO-540, 6 cylinders, 4-stroke
  combs: makeCombs({ engine: 2665, mainRotor: 400, tailRotor: 2379 }, 3),
  ranges: {
    rotor: { green: [100.5, 102.5], yellow: [], red: [] },
    engine: { green: [100.5, 102.5], yellow: [], red: [] },
  },
  governed: [101, 102],
  search: { minPercent: 55, maxPercent: 115, engineMinPercent: 45 },
};

/**
 * R22 Beta II constants — Robinson R22 POH sections 1-2, revised
 * 22 Feb 2024:
 *   https://robinsonstage.blob.core.windows.net/uploads/assets/r22_poh_1_f2700c9508.pdf
 *   https://robinsonstage.blob.core.windows.net/uploads/assets/r22_poh_2_a730a7b2f8.pdf
 * 100% = engine 2550 rpm, main rotor 510 rpm (POH performance
 * definitions). Engine Lycoming O-360-J2A, FOUR cylinder => 2 firings
 * per rev (vs R44's 3) — firing comb 85.0 Hz at 100%.
 * Tail 3265 rpm at 100% is DERIVED (3 ft 6 in diameter, 599 fps tip
 * speed at 100%: 599*60/(pi*3.5) = 3265), same status as the R44 tail
 * constant. Combs at 100%: main blade-pass 17.0 Hz, tail blade-pass
 * ~108.8 Hz, engine rotation 42.5 Hz, engine firing 85.0 Hz.
 * Beta II (O-360) tach markings: green 101-104% both E and R; rotor
 * yellow 90-101 and 104-110, red below 90 / above 110, yellow 60-70
 * (tail resonance); engine red arcs 90-101 and 104-110, yellow 60-70.
 * Governed/takeoff 102-104%, warm-up 70-75%, low rotor horn 97%,
 * power-on rotor limits 101-104%, power-off 90-110%.
 *
 * Aliasing geometry (vs R44): firing 85 Hz sits BELOW tail 108.8 Hz
 * (R44 firing is above tail). Exact coincidences at married RPM:
 * firing = 5x main blade-pass, rotation = 2.5x main. Split aliases:
 * engine fit e = 1.28*r would put firing on tail (out of search range
 * for governed rotor); e ~ 64 with rotor 100 puts firing at tail/2
 * (every other firing harmonic coincides with a tail harmonic — the
 * R22 analogue of the R44 rotor-100/engine-60 degenerate case, rotor
 * must still read correctly there). The explaining-away joint score
 * handles these the same way as R44; synthetic tests cover them.
 * Comb weights/caps assumed from R44 tuning (see makeCombs).
 */
export const R22_BETA2: AircraftProfile = {
  id: 'r22-beta2',
  label: 'R22 Beta II',
  rpmAt100: { engine: 2550, mainRotor: 510, tailRotor: 3265 },
  firingsPerRev: 2, // O-360-J2A, 4 cylinders, 4-stroke
  combs: makeCombs({ engine: 2550, mainRotor: 510, tailRotor: 3265 }, 2),
  ranges: {
    rotor: {
      green: [101, 104],
      yellow: [[60, 70], [90, 101], [104, 110]],
      red: [[0, 90], [110, 200]],
    },
    engine: {
      green: [101, 104],
      yellow: [[60, 70]],
      red: [[90, 101], [104, 110]],
    },
  },
  governed: [102, 104],
  search: { minPercent: 55, maxPercent: 115, engineMinPercent: 45 },
};

export const PROFILES: AircraftProfile[] = [R44, R22_BETA2];

export function profileById(id: string | undefined | null): AircraftProfile {
  return PROFILES.find((p) => p.id === id) ?? R44;
}

/**
 * UI color for a percent reading under a profile's ranges. Grey when
 * the fit is not trustworthy; green only inside the green band with a
 * confident fit; red/yellow inside encoded arcs; caution yellow
 * anywhere else (including unencoded territory).
 */
export function rangeColor(
  percent: number,
  ranges: RangeSet,
  confidence: number,
): string {
  if (confidence < 0.35) return '#8a8a8a';
  const inBand = (b: [number, number]) => percent >= b[0] && percent <= b[1];
  if (ranges.green && inBand(ranges.green) && confidence > 0.6) return '#2eff8b';
  // Yellow before red: the R22 rotor yellow 60-70 (tail resonance) arc
  // sits inside the red-below-90 region and must show yellow there.
  if (ranges.yellow.some(inBand)) return '#ffd60a';
  if (ranges.red.some(inBand)) return '#ff453a';
  return '#ffd60a';
}

export interface Estimate {
  /** Profile id this estimate was computed with ('r44' | 'r22-beta2'). */
  aircraftId: string;
  /**
   * Primary fitted percent RPM (e.g. 101.5). This is the ROTOR percent:
   * when married it is the joint married fit; when split it is the
   * rotor-only fit. Kept as `percent` for backward compatibility.
   */
  percent: number;
  /** Reported rotor percent (== percent). Main/tail gauges derive from it. */
  rotorPercent: number;
  /** Reported engine percent. Equals rotorPercent when married. */
  enginePercent: number;
  /** True when engine and rotor have clearly decoupled (autorotation,
   *  clutch engagement): |rotor - engine| > 3 points AND the split fit
   *  explains the spectrum materially better than the married fit.
   *  3 points is well above fit noise (~0.3) and well below a real
   *  autorotation split (~30), while a governor dip moves both together. */
  split: boolean;
  /** Joint married fit percent, even when split is reported. */
  marriedPercent: number;
  /** Raw separate fits before the married/split decision (diagnostics). */
  rotorFitPercent: number;
  engineFitPercent: number;
  /** 0..1 confidence in the rotor fit alone. */
  rotorConfidence: number;
  /** 0..1 confidence in the engine fit alone. */
  engineConfidence: number;
  engineRpm: number;
  mainRotorRpm: number;
  tailRotorRpm: number;
  /**
   * 0..1 overall. Low means: do not trust the gauges. When married this
   * is the v2 joint-fit confidence; when split it weights rotor 0.65 /
   * engine 0.35 (rotor is the safety-relevant reading).
   */
  confidence: number;
  /** Weighted mean dB above the local noise floor at comb harmonics.
   *  Married: joint comb score. Split: rotor-comb score. */
  scoreDb: number;
  /** Best score at least 2 percentage points away from the winner. */
  runnerUpDb: number;
  /** Diagnostics: explaining-away joint score (log-compressed scale) at
   *  the best split point vs at the married point. Their difference is
   *  the split evidence; logged for post-flight tuning. */
  splitJointScoreDb: number;
  marriedJointScoreDb: number;
  /** Log-compressed subsystem comb scores at the separate fits. */
  rotorScoreDb: number;
  engineScoreDb: number;
}

export interface EstimatorOptions {
  profile?: AircraftProfile;
  minPercent?: number;
  maxPercent?: number;
  /** Previous fitted percent, for continuity/tracking once locked. */
  previousPercent?: number;
  /** Confidence of the previous estimate; prior only applies if locked. */
  previousConfidence?: number;
  /** Previous rotor/engine percents; default to previousPercent. The
   *  split-fit prior is deliberately weak (see estimateFromSpectrum):
   *  a strong prior is what made v1 lose the governor-override dip. */
  previousRotorPercent?: number;
  previousEnginePercent?: number;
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

function buildHarmonics(
  profile: AircraftProfile,
  system?: 'rotor' | 'engine',
): Harmonic[] {
  const out: Harmonic[] = [];
  for (const comb of profile.combs) {
    if (system !== undefined && comb.system !== system) continue;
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
  compressed = false,
): number {
  let num = 0;
  let den = 0;
  const scale = percent / 100;
  for (const h of harmonics) {
    const f = h.freqAt100 * scale;
    // Clip each harmonic's contribution: one huge peak (e.g. a voice
    // formant or the low-RPM horn) must not dominate the joint fit.
    const raw = valueAt(norm, binHz, f);
    // Compressed variant (split fit only): log-compress instead of hard
    // clipping. With a hard 24 dB clip, a clean spectrum saturates —
    // true and alias comb placements both score ~24 and discrimination
    // vanishes (observed in synthetic split tests). Log compression
    // keeps strong-vs-moderate peak ordering. The married fit keeps
    // the v2 hard clip so its fixture behavior is unchanged.
    const v = compressed
      ? 8 * Math.log(1 + Math.max(0, raw) / 8)
      : Math.max(0, Math.min(24, raw));
    num += h.weight * v;
    den += h.weight;
  }
  return den > 0 ? num / den : 0;
}

interface CoarsePoint {
  p: number;
  s: number;
}

/** Coarse score curve for one harmonic set over [minP, maxP], 0.1 steps. */
function coarseCurve(
  norm: Float32Array,
  binHz: number,
  harmonics: Harmonic[],
  minP: number,
  maxP: number,
  compressed = false,
): CoarsePoint[] {
  const out: CoarsePoint[] = [];
  for (let p = minP; p <= maxP + 1e-9; p += 0.1) {
    out.push({ p, s: scorePercent(norm, binHz, harmonics, p, compressed) });
  }
  return out;
}

/** Golden-section maximization of scoreFn within ±0.1 of center. */
function refinePercent(
  scoreFn: (p: number) => number,
  center: number,
  minP: number,
  maxP: number,
): number {
  let lo = Math.max(minP, center - 0.1);
  let hi = Math.min(maxP, center + 0.1);
  const invPhi = (Math.sqrt(5) - 1) / 2;
  let x1 = hi - invPhi * (hi - lo);
  let x2 = lo + invPhi * (hi - lo);
  let f1 = scoreFn(x1);
  let f2 = scoreFn(x2);
  for (let iter = 0; iter < 40 && hi - lo > 0.005; iter++) {
    if (f1 < f2) {
      lo = x1; x1 = x2; f1 = f2;
      x2 = lo + invPhi * (hi - lo);
      f2 = scoreFn(x2);
    } else {
      hi = x2; x2 = x1; f2 = f1;
      x1 = hi - invPhi * (hi - lo);
      f1 = scoreFn(x1);
    }
  }
  return (lo + hi) / 2;
}

/**
 * Candidate percents from a score curve: local maxima, best first,
 * separated by >= 2.5 points. Keeping several candidates (not just the
 * winner) is essential for the split fit: each subsystem's 1-D curve
 * contains alias peaks where its combs land on the OTHER system's peaks
 * (see jointScore), and the true peak is not always the tallest.
 */
function candidatePeaks(curve: CoarsePoint[], maxCount: number): number[] {
  const maxima: CoarsePoint[] = [];
  for (let i = 0; i < curve.length; i++) {
    const prevS = i > 0 ? curve[i - 1].s : -Infinity;
    const nextS = i < curve.length - 1 ? curve[i + 1].s : -Infinity;
    if (curve[i].s >= prevS && curve[i].s >= nextS) maxima.push(curve[i]);
  }
  maxima.sort((a, b) => b.s - a.s);
  const out: number[] = [];
  for (const m of maxima) {
    if (out.every((p) => Math.abs(p - m.p) >= 2.5)) out.push(m.p);
    if (out.length >= maxCount) break;
  }
  return out;
}

/** v2 confidence formula: prominence + margin over far-away runner-up. */
function fitConfidence(scoreDb: number, runnerUpDb: number): number {
  const prominence = 1 - Math.exp(-Math.max(0, scoreDb - 2.5) / 4);
  const margin = 1 - Math.exp(-Math.max(0, scoreDb - runnerUpDb) / 2);
  return Math.max(0, Math.min(1, prominence * (0.35 + 0.65 * margin)));
}

function runnerUp(curve: CoarsePoint[], percent: number): number {
  let best = 0;
  for (const c of curve) {
    if (Math.abs(c.p - percent) >= 2 && c.s > best) best = c.s;
  }
  return best;
}

/**
 * Joint rotor+engine score with "explaining away".
 *
 * Why this is needed: the combs alias onto each other. Engine firing
 * (133.25 Hz at 100%) vs tail blade-pass (79.3 Hz): an engine fit at
 * e = (79.3/133.25)*k*r puts every firing harmonic exactly on a tail
 * harmonic (r=102, k=1 => e=60.7, inside the search range). Likewise a
 * rotor fit at r = (133.25/79.3)*e puts the whole tail comb on the
 * firing comb (e=65 => r=109.2). A naive sum of the two subsystem
 * scores rewards those aliases for re-explaining peaks the other
 * system already explains.
 *
 * So here a harmonic's contribution is discounted by how many
 * harmonics of the OTHER system land at (nearly) the same frequency:
 * discount = 1 / (1 + sum exp(-(ln(f/f_other)/0.014)^2)). Coincident
 * peaks are counted roughly once between the two systems, and the
 * denominator is the FIXED total harmonic weight, so an alias fit that
 * only re-explains the other system's peaks gains ~nothing over
 * (R22 geometry differs — firing below tail, degenerate near
 * rotor 100 / engine 64 — see R22_BETA2 comment; same mechanism.)
 * leaving that system unexplained — while a true second system, whose
 * peaks are at distinct frequencies, adds its full score. The smooth
 * Gaussian discount (1.4% width, about a semitone/4) also keeps the
 * score differentiable enough for golden-section refinement, unlike a
 * hard clustering threshold.
 */
interface JointScorer {
  score: (rotorPercent: number, enginePercent: number) => number;
}

function makeJointScorer(
  norm: Float32Array,
  binHz: number,
  rotorHarmonics: Harmonic[],
  engineHarmonics: Harmonic[],
): JointScorer {
  const totalWeight =
    rotorHarmonics.reduce((a, h) => a + h.weight, 0) +
    engineHarmonics.reduce((a, h) => a + h.weight, 0);
  // ln(freqRotor100 / freqEngine100) for every cross pair; at candidate
  // percents the log ratio shifts by ln(r/e), so overlap checks are cheap.
  const pairLog: number[] = [];
  for (const rh of rotorHarmonics) {
    for (const eh of engineHarmonics) {
      pairLog.push(Math.log(rh.freqAt100 / eh.freqAt100));
    }
  }
  const nE = engineHarmonics.length;
  const overlap = (logRatio: number) =>
    Math.abs(logRatio) < 0.06
      ? Math.exp(-Math.pow(logRatio / 0.014, 2))
      : 0;

  return {
    score(rotorPercent: number, enginePercent: number): number {
      const delta = Math.log(rotorPercent / enginePercent);
      // Per-harmonic overlap sums with the other system.
      const rotorOverlap = new Float64Array(rotorHarmonics.length);
      const engineOverlap = new Float64Array(nE);
      for (let i = 0; i < rotorHarmonics.length; i++) {
        for (let j = 0; j < nE; j++) {
          const o = overlap(pairLog[i * nE + j] + delta);
          if (o === 0) continue;
          // Weight the overlap by relative harmonic weight: a weak
          // main-blade-pass harmonic (dense comb, low weight) landing
          // near a strong firing harmonic does not "explain" that
          // peak, and must not discount it much. Equal-weight
          // coincidences discount each side by half (peak counted
          // once); a much weaker coincident harmonic barely discounts
          // the stronger one.
          rotorOverlap[i] += (o * engineHarmonics[j].weight) / rotorHarmonics[i].weight;
          engineOverlap[j] += (o * rotorHarmonics[i].weight) / engineHarmonics[j].weight;
        }
      }
      let num = 0;
      const add = (harmonics: Harmonic[], percent: number, overlaps: Float64Array) => {
        const scale = percent / 100;
        for (let i = 0; i < harmonics.length; i++) {
          // Log-compressed, matching the subsystem curves (see
          // scorePercent): hard clipping saturates and aliases win.
          const v =
            8 *
            Math.log(
              1 +
                Math.max(0, valueAt(norm, binHz, harmonics[i].freqAt100 * scale)) /
                  8,
            );
          num += (harmonics[i].weight * v) / (1 + overlaps[i]);
        }
      };
      add(rotorHarmonics, rotorPercent, rotorOverlap);
      add(engineHarmonics, enginePercent, engineOverlap);
      return totalWeight > 0 ? num / totalWeight : 0;
    },
  };
}

/**
 * Fit percent RPM to a dB magnitude spectrum.
 * `db` is indexed by FFT bin (length fftSize/2, as from AnalyserNode
 * getFloatFrequencyData or from spectrumDbFromPcm below).
 *
 * Returns the married fit when engine and rotor agree, and a split
 * (autorotation) fit when they clearly decouple. See Estimate.
 */
export function estimateFromSpectrum(
  db: Float32Array,
  sampleRate: number,
  fftSize: number,
  options: EstimatorOptions = {},
): Estimate {
  const profile = options.profile ?? R44;
  const minP = options.minPercent ?? profile.search.minPercent;
  const maxP = options.maxPercent ?? profile.search.maxPercent;
  // Engine can idle well below rotor speed in autorotation; search lower.
  const engineMinP = Math.min(minP, profile.search.engineMinPercent);
  const binHz = sampleRate / fftSize;
  const norm = normalizeSpectrum(db, sampleRate, fftSize);
  const harmonics = buildHarmonics(profile);
  const rotorHarmonics = buildHarmonics(profile, 'rotor');
  const engineHarmonics = buildHarmonics(profile, 'engine');

  // --- Married fit: exactly the v2 algorithm (all combs, one percent,
  // continuity prior on the coarse search only, refinement prior-free).
  // Keeping it byte-for-byte preserves the real-spectrum fixture result.
  const prior =
    options.previousPercent !== undefined &&
    (options.previousConfidence ?? 0) > 0.5
      ? options.previousPercent
      : undefined;
  const priorBonus = (p: number) =>
    prior === undefined ? 0 : 1.6 * Math.exp(-Math.pow((p - prior) / 1.6, 2));

  const marriedCurveRaw = coarseCurve(norm, binHz, harmonics, minP, maxP);
  let marriedCoarseP = minP;
  let marriedCoarseScore = -Infinity;
  for (const c of marriedCurveRaw) {
    const s = c.s + priorBonus(c.p);
    if (s > marriedCoarseScore) {
      marriedCoarseScore = s;
      marriedCoarseP = c.p;
    }
  }
  const marriedPercent = refinePercent(
    (p) => scorePercent(norm, binHz, harmonics, p),
    marriedCoarseP,
    minP,
    maxP,
  );
  const marriedScoreDb = scorePercent(norm, binHz, harmonics, marriedPercent);
  const marriedRunnerUpDb = runnerUp(marriedCurveRaw, marriedPercent);
  const marriedConfidence = fitConfidence(marriedScoreDb, marriedRunnerUpDb);

  // --- Split fit: candidate peaks from each subsystem's raw 1-D curve
  // (no continuity prior — a prior anchored at governed RPM is exactly
  // what must not suppress a real split or dip), scored jointly with
  // explaining-away, then alternating refinement.
  const rotorCurve = coarseCurve(norm, binHz, rotorHarmonics, minP, maxP, true);
  const engineCurve = coarseCurve(norm, binHz, engineHarmonics, engineMinP, maxP, true);
  const rotorCandidates = candidatePeaks(rotorCurve, 6);
  const engineCandidates = candidatePeaks(engineCurve, 6);
  if (!rotorCandidates.some((p) => Math.abs(p - marriedPercent) < 2.5)) {
    rotorCandidates.push(marriedPercent);
  }
  if (!engineCandidates.some((p) => Math.abs(p - marriedPercent) < 2.5)) {
    engineCandidates.push(marriedPercent);
  }

  const joint = makeJointScorer(norm, binHz, rotorHarmonics, engineHarmonics);
  // Weak continuity prior for pair selection only (0.25 dB max): breaks
  // ties toward where we were, cannot hold a fit against real data.
  const prevRotor = options.previousRotorPercent ?? options.previousPercent;
  const prevEngine = options.previousEnginePercent ?? options.previousPercent;
  const pairPrior = (r: number, e: number) => {
    if ((options.previousConfidence ?? 0) <= 0.5) return 0;
    let bonus = 0;
    if (prevRotor !== undefined) {
      bonus += 0.125 * Math.exp(-Math.pow((r - prevRotor) / 3, 2));
    }
    if (prevEngine !== undefined) {
      bonus += 0.125 * Math.exp(-Math.pow((e - prevEngine) / 3, 2));
    }
    return bonus;
  };

  // Pair-selection objective: explaining-away joint score PLUS a
  // fraction of the two 1-D subsystem scores. Pure joint score alone
  // has a failure mode: a rational-ratio alias (e.g. engine fit at
  // 100% when truth is 75% — every 3rd firing harmonic lands on a real
  // peak, the rest on dense main-rotor harmonics) can edge out the
  // truth because it suffers less overlap discount. The 1-D terms
  // anchor each fit to its own comb's true peak; the joint term still
  // vetoes pure aliases (tail-comb-as-firing etc.), whose 1-D score is
  // high but whose joint gain is ~0. The married/split DECISION below
  // uses the pure joint gain, not this objective.
  const objective = (r: number, e: number) =>
    joint.score(r, e) +
    0.25 *
      (scorePercent(norm, binHz, rotorHarmonics, r, true) +
        scorePercent(norm, binHz, engineHarmonics, e, true)) /
      2;

  let bestR = marriedPercent;
  let bestE = marriedPercent;
  let bestObjective = -Infinity;
  for (const r of rotorCandidates) {
    for (const e of engineCandidates) {
      const s = objective(r, e) + pairPrior(r, e);
      if (s > bestObjective) {
        bestObjective = s;
        bestR = r;
        bestE = e;
      }
    }
  }
  // Alternating refinement on the objective (prior-free).
  for (let round = 0; round < 2; round++) {
    bestR = refinePercent((r) => objective(r, bestE), bestR, minP, maxP);
    bestE = refinePercent((e) => objective(bestR, e), bestE, engineMinP, maxP);
  }
  const splitJointScore = joint.score(bestR, bestE);
  const marriedJointScore = joint.score(marriedPercent, marriedPercent);

  const rotorScoreDb = scorePercent(norm, binHz, rotorHarmonics, bestR, true);
  const engineScoreDb = scorePercent(norm, binHz, engineHarmonics, bestE, true);
  const rotorConfidence = fitConfidence(rotorScoreDb, runnerUp(rotorCurve, bestR));
  const engineConfidence = fitConfidence(engineScoreDb, runnerUp(engineCurve, bestE));

  // Married-vs-split decision. Split requires ALL of:
  //  - divergence > 3 points (above fit noise, below real splits),
  //  - joint score gain > 0.9 over the married point (the split must
  //    explain materially more of the spectrum; alias fits gain ~0 by
  //    construction of the explaining-away score). Synthetic margins:
  //    married cases gain <= 0.53, true autorotation splits >= 1.02
  //    (except the degenerate rotor 100 / engine 60 case, where the
  //    firing comb sits almost exactly on the tail comb and the split
  //    is genuinely near-unobservable — rotor still reads correctly
  //    via the married fit there).
  //  - each subsystem individually explains something real. This gate
  //    was > 5 (synthetic calibration) until the first REAL
  //    autorotation spectrum (R22, 2026-12-31: rotor fit 100.95,
  //    engine fit 72.62, gain 1.13) scored rotor 4.13 / engine 4.74
  //    and was suppressed, leaving the married 72.7% as the headline
  //    rotor reading. Real cabin scores run far below synthetic
  //    (~12). Margins measured 2026-12-31: 600 noise-only trials
  //    (both profiles) produced zero splits at a 3.5 gate combined
  //    with the gain gate (the one noise case with gain > 0.9 had
  //    min subsystem score 3.36); married synthetic/real gains are
  //    <= 0.29, so the gain gate, not this one, rejects married
  //    false splits. Gate is therefore 3.5, 0.63 below the real
  //    autorotation min score.
  //  - safety tier: divergence > 10 points (unmistakably decoupled;
  //    no married condition diverges that far) with gain > 0.9
  //    declares split down to min score 3.0. Rotor correctness beats
  //    split-label purity: a married headline in that regime is the
  //    engine number masquerading as rotor. Cost measured: 1/600
  //    noise-only trials would declare a (low-confidence, grey)
  //    split; married cases remain blocked by the gain gate.
  const divergence = Math.abs(bestR - bestE);
  const gain = splitJointScore - marriedJointScore;
  const minSubsystemScore = Math.min(rotorScoreDb, engineScoreDb);
  const split =
    gain > 0.9 &&
    ((divergence > 3 && minSubsystemScore > 3.5) ||
      (divergence > 10 && minSubsystemScore > 3.0));

  const rotorPercent = split ? bestR : marriedPercent;
  const enginePercent = split ? bestE : marriedPercent;
  const confidence = split
    ? 0.65 * rotorConfidence + 0.35 * engineConfidence
    : marriedConfidence;

  return {
    aircraftId: profile.id,
    percent: rotorPercent,
    rotorPercent,
    enginePercent,
    split,
    marriedPercent,
    rotorFitPercent: bestR,
    engineFitPercent: bestE,
    rotorConfidence,
    engineConfidence,
    engineRpm: profile.rpmAt100.engine * (enginePercent / 100),
    mainRotorRpm: profile.rpmAt100.mainRotor * (rotorPercent / 100),
    tailRotorRpm: profile.rpmAt100.tailRotor * (rotorPercent / 100),
    confidence,
    scoreDb: split ? rotorScoreDb : marriedScoreDb,
    runnerUpDb: split ? runnerUp(rotorCurve, bestR) : marriedRunnerUpDb,
    splitJointScoreDb: splitJointScore,
    marriedJointScoreDb: marriedJointScore,
    rotorScoreDb,
    engineScoreDb,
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
