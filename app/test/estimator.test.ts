import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  R22_BETA2,
  R44,
  decimate,
  estimateFromPcm,
  estimateFromSpectrum,
  profileById,
  rangeColor,
  type AircraftProfile,
} from '../src/estimator.ts';

// Deterministic PRNG so tests are reproducible.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const SR = 16000;
const N = 32768;

/**
 * Synthetic cabin audio: sine harmonics of every comb of the given
 * profile (default R44), amplitudes
 * decaying with frequency, plus broadband noise. Rotor combs (main +
 * tail blade-pass) are generated at `rotorPercent`, engine combs
 * (rotation + firing) at `enginePercent`, so autorotation splits can
 * be synthesized. `dampAboveHz`: harmonics above this get strongly
 * attenuated, simulating a phone resting on a knee (clothing/body
 * shadowing eats high harmonics). `engineScale`/`rotorScale` attenuate
 * one system (e.g. a quiet idling engine in autorotation).
 */
function synthPcm(
  rotorPercent: number,
  enginePercent: number = rotorPercent,
  opts: {
    dampAboveHz?: number;
    seed?: number;
    signal?: boolean;
    engineScale?: number;
    rotorScale?: number;
    noiseScale?: number;
    profile?: AircraftProfile;
  } = {},
) {
  const profile = opts.profile ?? R44;
  const rand = rng(opts.seed ?? 12345);
  const pcm = new Float32Array(N);
  // Synthetic comb amplitudes are FIXED here, deliberately not read from
  // comb.weight: estimator weight tuning must not quietly change the
  // synthetic signal it is tested against.
  const synthAmp: Record<string, number> = {
    'main blade-pass': 0.55,
    'engine rotation': 0.5,
    'tail blade-pass': 1.0,
    'engine firing': 1.15,
  };
  if (opts.signal !== false) {
    for (const comb of profile.combs) {
      const percent = comb.system === 'rotor' ? rotorPercent : enginePercent;
      const scale =
        comb.system === 'rotor' ? (opts.rotorScale ?? 1) : (opts.engineScale ?? 1);
      for (let k = 1; ; k++) {
        const f = comb.fundamentalHz * k * (percent / 100);
        if (f > 1400) break;
        if (f < 20) continue;
        let amp = (0.16 * synthAmp[comb.label] * scale) / (1 + f / 280);
        if (opts.dampAboveHz !== undefined && f > opts.dampAboveHz) {
          amp *= Math.pow(10, -30 / 20); // -30 dB above the knee-damping corner
        }
        const phase = rand() * 2 * Math.PI;
        const w = (2 * Math.PI * f) / SR;
        for (let i = 0; i < N; i++) pcm[i] += amp * Math.sin(w * i + phase);
      }
    }
  }
  // Broadband noise, slightly low-passed (cabin rumble + hiss).
  let lp = 0;
  for (let i = 0; i < N; i++) {
    const white = rand() * 2 - 1;
    lp += 0.18 * (white - lp);
    pcm[i] += (opts.noiseScale ?? 1) * (0.05 * white + 0.22 * lp);
  }
  return pcm;
}

for (const percent of [70, 90, 101.5, 108]) {
  test(`recovers ${percent}% RPM from synthetic PCM`, () => {
    const est = estimateFromPcm(synthPcm(percent, percent, { seed: 1000 + percent }), SR);
    assert.ok(
      Math.abs(est.percent - percent) <= 0.3,
      `expected ${percent} ±0.3, got ${est.percent.toFixed(3)} (conf ${est.confidence.toFixed(2)})`,
    );
    assert.ok(est.confidence > 0.5, `confidence too low: ${est.confidence}`);
    // Married: no split, rotor == engine == percent, gauges derive from it.
    assert.equal(est.split, false, 'married synthetic must not declare split');
    assert.equal(est.rotorPercent, est.percent);
    assert.equal(est.enginePercent, est.percent);
    assert.ok(Math.abs(est.mainRotorRpm - 4 * est.percent) < 1e-6);
    assert.ok(Math.abs(est.engineRpm - 26.65 * est.percent) < 1e-6);
    assert.ok(Math.abs(est.tailRotorRpm - 23.79 * est.percent) < 1e-6);
  });
}

test('recovers 101.5% with knee-damped harmonics above 400 Hz', () => {
  const est = estimateFromPcm(synthPcm(101.5, 101.5, { dampAboveHz: 400, seed: 777 }), SR);
  assert.ok(
    Math.abs(est.percent - 101.5) <= 0.3,
    `expected 101.5 ±0.3, got ${est.percent.toFixed(3)} (conf ${est.confidence.toFixed(2)}, score ${est.scoreDb.toFixed(1)} dB)`,
  );
});

test('recovers 90% with knee-damped harmonics above 400 Hz', () => {
  const est = estimateFromPcm(synthPcm(90, 90, { dampAboveHz: 400, seed: 778 }), SR);
  assert.ok(
    Math.abs(est.percent - 90) <= 0.3,
    `expected 90 ±0.3, got ${est.percent.toFixed(3)} (conf ${est.confidence.toFixed(2)})`,
  );
});

test('noise only reports low confidence', () => {
  const est = estimateFromPcm(synthPcm(0, 0, { signal: false, seed: 4242 }), SR);
  assert.ok(est.confidence < 0.35, `confidence should be low, got ${est.confidence}`);
  assert.equal(est.split, false, 'noise must not declare split');
});

test('continuity prior does not bias a locked estimate', () => {
  const est = estimateFromPcm(synthPcm(101.5, 101.5, { seed: 999 }), SR, {
    previousPercent: 101.0,
    previousConfidence: 0.9,
  });
  assert.ok(Math.abs(est.percent - 101.5) <= 0.3, `got ${est.percent.toFixed(3)}`);
});

test('decimate by 3 from 48 kHz still recovers percent', () => {
  // Build at 48 kHz by upsampling the 16 kHz synth x3 (zero-order hold is
  // crude but the boxcar decimation should undo it well enough <1.2 kHz).
  const base = synthPcm(101.5, 101.5, { seed: 31337 });
  const up = new Float32Array(base.length * 3);
  for (let i = 0; i < base.length; i++) {
    up[i * 3] = up[i * 3 + 1] = up[i * 3 + 2] = base[i];
  }
  const est = estimateFromPcm(decimate(up, 3), SR);
  assert.ok(Math.abs(est.percent - 101.5) <= 0.3, `got ${est.percent.toFixed(3)}`);
});

test('real R44 spectrum 2026-12-28 11:40 PST reads ~101.8% (installed tach 102%)', () => {
  // Fixture is the exact spectrum snapshot wurzel pasted from the widget
  // in flight (48 kHz, FFT 32768, [freqHz, dB] pairs 10.3-1500 Hz).
  // v1 estimator read 101.78% at confidence 0.53 on the live spectrum;
  // v2 weights must keep the value and improve confidence.
  const fixture = JSON.parse(
    readFileSync(new URL('./fixtures/r44-2026-12-28-1140.json', import.meta.url), 'utf8'),
  );
  const binHz = fixture.sampleRate / fixture.fftSize;
  const maxBin = Math.round(
    fixture.spectrumHzDb[fixture.spectrumHzDb.length - 1][0] / binHz,
  );
  const db = new Float32Array(maxBin + 1).fill(-120);
  for (const [freqHz, dbValue] of fixture.spectrumHzDb) {
    db[Math.round(freqHz / binHz)] = dbValue;
  }
  const est = estimateFromSpectrum(db, fixture.sampleRate, fixture.fftSize);
  assert.ok(
    est.percent >= 101.5 && est.percent <= 102.1,
    `expected 101.5-102.1%, got ${est.percent.toFixed(3)}`,
  );
  assert.ok(
    est.confidence >= 0.6,
    `confidence should beat v1's 0.53, got ${est.confidence.toFixed(3)}`,
  );
  // Real governed flight: married, rotor == engine.
  assert.equal(est.split, false, 'real governed spectrum must not declare split');
  assert.equal(est.rotorPercent, est.percent);
  assert.equal(est.enginePercent, est.percent);
});

// --- v3 split (autorotation) tests -------------------------------------
// Rotor accuracy target <= 0.5 points, engine <= 1.0 (actual synthetic
// errors are ~0.05; assertions keep headroom for seed variation while
// staying far tighter than the ~30-point split being detected).

for (const [rotor, engine] of [
  [102, 70],
  [95, 65],
  [108, 75],
] as const) {
  test(`autorotation split rotor ${rotor}% / engine ${engine}%`, () => {
    const est = estimateFromPcm(synthPcm(rotor, engine, { seed: 5000 + rotor }), SR);
    assert.equal(est.split, true, `expected split, gain ${(est.splitJointScoreDb - est.marriedJointScoreDb).toFixed(2)}`);
    assert.ok(
      Math.abs(est.rotorPercent - rotor) <= 0.5,
      `rotor expected ${rotor} ±0.5, got ${est.rotorPercent.toFixed(3)}`,
    );
    assert.ok(
      Math.abs(est.enginePercent - engine) <= 1.0,
      `engine expected ${engine} ±1.0, got ${est.enginePercent.toFixed(3)}`,
    );
    // percent is the rotor reading; gauges split accordingly.
    assert.equal(est.percent, est.rotorPercent);
    assert.ok(Math.abs(est.mainRotorRpm - 4 * rotor) <= 2);
    assert.ok(Math.abs(est.tailRotorRpm - 23.79 * rotor) <= 12);
    assert.ok(Math.abs(est.engineRpm - 26.65 * engine) <= 27);
    assert.ok(est.rotorConfidence > 0.5, `rotor confidence ${est.rotorConfidence}`);
  });
}

test('autorotation split survives knee damping above 400 Hz', () => {
  const est = estimateFromPcm(
    synthPcm(102, 70, { dampAboveHz: 400, seed: 6001 }),
    SR,
  );
  assert.equal(est.split, true);
  assert.ok(Math.abs(est.rotorPercent - 102) <= 0.5, `rotor ${est.rotorPercent.toFixed(2)}`);
  assert.ok(Math.abs(est.enginePercent - 70) <= 1.0, `engine ${est.enginePercent.toFixed(2)}`);
});

test('autorotation split with quiet idling engine (x0.4 amplitude)', () => {
  const est = estimateFromPcm(synthPcm(102, 70, { engineScale: 0.4, seed: 6002 }), SR);
  assert.equal(est.split, true);
  assert.ok(Math.abs(est.rotorPercent - 102) <= 0.5, `rotor ${est.rotorPercent.toFixed(2)}`);
  assert.ok(Math.abs(est.enginePercent - 70) <= 1.0, `engine ${est.enginePercent.toFixed(2)}`);
});

for (const percent of [101.8, 72, 98]) {
  test(`married ${percent}% does not declare split`, () => {
    // 101.8 governed, 72 idle, 98 governor-override dip (both move together).
    const est = estimateFromPcm(synthPcm(percent, percent, { seed: 7000 + percent }), SR);
    assert.equal(est.split, false, `gain ${(est.splitJointScoreDb - est.marriedJointScoreDb).toFixed(2)}`);
    assert.ok(
      Math.abs(est.percent - percent) <= 0.3,
      `expected ${percent} ±0.3, got ${est.percent.toFixed(3)}`,
    );
  });
}

test('degenerate split rotor 100 / engine 60 still reads rotor correctly', () => {
  // Engine firing comb (80 Hz) sits almost exactly on the tail comb
  // (79.3 Hz): the split is near-unobservable and may not be declared.
  // The safety-relevant requirement is that ROTOR still reads ~100.
  const est = estimateFromPcm(synthPcm(100, 60, { seed: 8001 }), SR);
  assert.ok(
    Math.abs(est.rotorPercent - 100) <= 0.5,
    `rotor expected 100 ±0.5, got ${est.rotorPercent.toFixed(3)} (split=${est.split})`,
  );
});

// --- R22 Beta II tests (2026-12-31, synthetic only) ---------------------
// Constants: R22 POH sections 1-2 rev 22 Feb 2024 (see estimator.ts).
// Comb amplitudes in synthPcm are the R44-assumed ones; real Beta II
// cabin amplitudes are unmeasured until today's flight data.

test('R22 profile constants and comb fundamentals', () => {
  assert.equal(R22_BETA2.id, 'r22-beta2');
  assert.equal(profileById('r22-beta2'), R22_BETA2);
  assert.equal(profileById('bogus'), R44);
  assert.equal(R22_BETA2.firingsPerRev, 2);
  const byLabel = Object.fromEntries(
    R22_BETA2.combs.map((c) => [c.label, c.fundamentalHz]),
  );
  assert.ok(Math.abs(byLabel['main blade-pass'] - 17.0) < 0.01);
  assert.ok(Math.abs(byLabel['tail blade-pass'] - 108.83) < 0.05);
  assert.ok(Math.abs(byLabel['engine rotation'] - 42.5) < 0.01);
  assert.ok(Math.abs(byLabel['engine firing'] - 85.0) < 0.01);
});

for (const [rotor, engine, label] of [
  [103, 103, 'married governed 103'],
  [72, 72, 'married idle/warm-up 72'],
  [102, 70, 'autorotation rotor 102 / engine 70'],
  [97, 65, 'autorotation rotor 97 (low-rotor horn) / engine 65'],
] as const) {
  test(`R22 ${label}`, () => {
    const est = estimateFromPcm(
      synthPcm(rotor, engine, { seed: 9000 + rotor, profile: R22_BETA2 }),
      SR,
      { profile: R22_BETA2 },
    );
    assert.equal(est.aircraftId, 'r22-beta2');
    assert.equal(
      est.split,
      rotor !== engine,
      `split classification, gain ${(est.splitJointScoreDb - est.marriedJointScoreDb).toFixed(2)}`,
    );
    assert.ok(
      Math.abs(est.rotorPercent - rotor) <= 0.5,
      `rotor expected ${rotor} ±0.5, got ${est.rotorPercent.toFixed(3)}`,
    );
    assert.ok(
      Math.abs(est.enginePercent - engine) <= 1.0,
      `engine expected ${engine} ±1.0, got ${est.enginePercent.toFixed(3)}`,
    );
    // Gauges derive from R22 constants: main 510, engine 2550, tail 3265 @100%.
    assert.ok(Math.abs(est.mainRotorRpm - 5.1 * rotor) <= 3);
    assert.ok(Math.abs(est.engineRpm - 25.5 * engine) <= 26);
    assert.ok(Math.abs(est.tailRotorRpm - 32.65 * rotor) <= 17);
  });
}

test('R22 married governed 103 survives knee damping above 400 Hz', () => {
  const est = estimateFromPcm(
    synthPcm(103, 103, { dampAboveHz: 400, seed: 9101, profile: R22_BETA2 }),
    SR,
    { profile: R22_BETA2 },
  );
  assert.equal(est.split, false);
  assert.ok(
    Math.abs(est.rotorPercent - 103) <= 0.5,
    `rotor ${est.rotorPercent.toFixed(3)} (conf ${est.confidence.toFixed(2)})`,
  );
});

test('R22 degenerate split rotor 100 / engine 64 still reads rotor correctly', () => {
  // Firing comb at 54.4 Hz = tail blade-pass / 2: every other firing
  // harmonic coincides with a tail harmonic. Split may or may not
  // declare; rotor must read ~100 either way.
  const est = estimateFromPcm(
    synthPcm(100, 64, { seed: 9102, profile: R22_BETA2 }),
    SR,
    { profile: R22_BETA2 },
  );
  assert.ok(
    Math.abs(est.rotorPercent - 100) <= 0.5,
    `rotor expected 100 ±0.5, got ${est.rotorPercent.toFixed(3)} (split=${est.split})`,
  );
});

test('range colors follow profile tach markings', () => {
  // R22 green 101-104 both systems.
  assert.equal(rangeColor(103, R22_BETA2.ranges.rotor, 0.9), '#2eff8b');
  assert.equal(rangeColor(103, R22_BETA2.ranges.engine, 0.9), '#2eff8b');
  // Rotor 97: yellow arc. Rotor 85: red. Rotor 65: yellow (tail resonance).
  assert.equal(rangeColor(97, R22_BETA2.ranges.rotor, 0.9), '#ffd60a');
  assert.equal(rangeColor(85, R22_BETA2.ranges.rotor, 0.9), '#ff453a');
  assert.equal(rangeColor(65, R22_BETA2.ranges.rotor, 0.9), '#ffd60a');
  // Engine 97 / 106: red arcs. Engine 65: yellow.
  assert.equal(rangeColor(97, R22_BETA2.ranges.engine, 0.9), '#ff453a');
  assert.equal(rangeColor(106, R22_BETA2.ranges.engine, 0.9), '#ff453a');
  assert.equal(rangeColor(65, R22_BETA2.ranges.engine, 0.9), '#ffd60a');
  // Low confidence always grey; R44 display band preserved.
  assert.equal(rangeColor(103, R22_BETA2.ranges.rotor, 0.2), '#8a8a8a');
  assert.equal(rangeColor(101.8, R44.ranges.rotor, 0.64), '#2eff8b');
});

test('real R22 autorotation spectrum 2026-12-31 declares split, rotor ~101', () => {
  // Fixture: exact spectrum snapshot from the widget in flight
  // (48 kHz phone mic, FFT 32768). At capture the estimator fit
  // rotor 100.95 / engine 72.62 with gain 1.13 but did NOT declare
  // split (subsystem scores 4.13/4.74 under the old >5 gate) and
  // headlined married 72.68%. Regression: split must declare and
  // the headline must be the rotor fit.
  const fixture = JSON.parse(
    readFileSync(
      new URL('./fixtures/r22-2026-12-31-autorotation.json', import.meta.url),
      'utf8',
    ),
  );
  const binHz = fixture.sampleRate / fixture.fftSize;
  const maxBin = Math.round(
    fixture.spectrumHzDb[fixture.spectrumHzDb.length - 1][0] / binHz,
  );
  const db = new Float32Array(maxBin + 1).fill(-120);
  for (const [freqHz, dbValue] of fixture.spectrumHzDb) {
    db[Math.round(freqHz / binHz)] = dbValue;
  }
  const est = estimateFromSpectrum(db, fixture.sampleRate, fixture.fftSize, {
    profile: R22_BETA2,
  });
  assert.equal(est.split, true, 'real autorotation must declare split');
  assert.ok(
    Math.abs(est.rotorPercent - 100.9) <= 1.0,
    `rotor expected 100.9 ±1, got ${est.rotorPercent.toFixed(3)}`,
  );
  assert.ok(
    Math.abs(est.enginePercent - 72.6) <= 1.5,
    `engine expected 72.6 ±1.5, got ${est.enginePercent.toFixed(3)}`,
  );
  assert.equal(est.percent, est.rotorPercent);
});

test('R22 autorotation at real-world score levels declares split', () => {
  // Noise x15 brings subsystem scores to ~4.9/6.3 (real capture:
  // 4.13/4.74), far below clean synthetic ~12. Old >5 gate
  // suppressed this; headline must be rotor, not married engine.
  const est = estimateFromPcm(
    synthPcm(101, 73, { seed: 9300, profile: R22_BETA2, noiseScale: 15 }),
    SR,
    { profile: R22_BETA2 },
  );
  assert.equal(
    est.split,
    true,
    `scores ${est.rotorScoreDb.toFixed(2)}/${est.engineScoreDb.toFixed(2)}, gain ${(est.splitJointScoreDb - est.marriedJointScoreDb).toFixed(2)}`,
  );
  assert.ok(Math.abs(est.rotorPercent - 101) <= 0.5, `rotor ${est.rotorPercent.toFixed(2)}`);
  assert.ok(Math.abs(est.enginePercent - 73) <= 1.0, `engine ${est.enginePercent.toFixed(2)}`);
});

test('R22 married governed at real-world score levels does not split', () => {
  const est = estimateFromPcm(
    synthPcm(103, 103, { seed: 9301, profile: R22_BETA2, noiseScale: 15 }),
    SR,
    { profile: R22_BETA2 },
  );
  assert.equal(est.split, false);
  assert.ok(Math.abs(est.rotorPercent - 103) <= 0.5, `rotor ${est.rotorPercent.toFixed(2)}`);
});
