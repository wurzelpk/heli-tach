import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { R44, decimate, estimateFromPcm, estimateFromSpectrum } from '../src/estimator.ts';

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
 * Synthetic cabin audio: sine harmonics of every R44 comb at the given
 * percent, amplitudes decaying with frequency, plus broadband noise.
 * `dampAboveHz`: harmonics above this get strongly attenuated, simulating
 * a phone resting on a knee (clothing/body shadowing eats high harmonics).
 */
function synthPcm(percent: number, opts: { dampAboveHz?: number; seed?: number; signal?: boolean } = {}) {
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
    for (const comb of R44.combs) {
      for (let k = 1; ; k++) {
        const f = comb.fundamentalHz * k * (percent / 100);
        if (f > 1400) break;
        if (f < 20) continue;
        let amp = (0.16 * synthAmp[comb.label]) / (1 + f / 280);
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
    pcm[i] += 0.05 * white + 0.22 * lp;
  }
  return pcm;
}

for (const percent of [70, 90, 101.5, 108]) {
  test(`recovers ${percent}% RPM from synthetic PCM`, () => {
    const est = estimateFromPcm(synthPcm(percent, { seed: 1000 + percent }), SR);
    assert.ok(
      Math.abs(est.percent - percent) <= 0.3,
      `expected ${percent} ±0.3, got ${est.percent.toFixed(3)} (conf ${est.confidence.toFixed(2)})`,
    );
    assert.ok(est.confidence > 0.5, `confidence too low: ${est.confidence}`);
    // Gauges derive from the single fitted percent.
    assert.ok(Math.abs(est.mainRotorRpm - 4 * est.percent) < 1e-6);
    assert.ok(Math.abs(est.engineRpm - 26.65 * est.percent) < 1e-6);
    assert.ok(Math.abs(est.tailRotorRpm - 23.79 * est.percent) < 1e-6);
  });
}

test('recovers 101.5% with knee-damped harmonics above 400 Hz', () => {
  const est = estimateFromPcm(synthPcm(101.5, { dampAboveHz: 400, seed: 777 }), SR);
  assert.ok(
    Math.abs(est.percent - 101.5) <= 0.3,
    `expected 101.5 ±0.3, got ${est.percent.toFixed(3)} (conf ${est.confidence.toFixed(2)}, score ${est.scoreDb.toFixed(1)} dB)`,
  );
});

test('recovers 90% with knee-damped harmonics above 400 Hz', () => {
  const est = estimateFromPcm(synthPcm(90, { dampAboveHz: 400, seed: 778 }), SR);
  assert.ok(
    Math.abs(est.percent - 90) <= 0.3,
    `expected 90 ±0.3, got ${est.percent.toFixed(3)} (conf ${est.confidence.toFixed(2)})`,
  );
});

test('noise only reports low confidence', () => {
  const est = estimateFromPcm(synthPcm(0, { signal: false, seed: 4242 }), SR);
  assert.ok(est.confidence < 0.35, `confidence should be low, got ${est.confidence}`);
});

test('continuity prior does not bias a locked estimate', () => {
  const est = estimateFromPcm(synthPcm(101.5, { seed: 999 }), SR, {
    previousPercent: 101.0,
    previousConfidence: 0.9,
  });
  assert.ok(Math.abs(est.percent - 101.5) <= 0.3, `got ${est.percent.toFixed(3)}`);
});

test('decimate by 3 from 48 kHz still recovers percent', () => {
  // Build at 48 kHz by upsampling the 16 kHz synth x3 (zero-order hold is
  // crude but the boxcar decimation should undo it well enough <1.2 kHz).
  const base = synthPcm(101.5, { seed: 31337 });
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
});
