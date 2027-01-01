# R22 Beta II first real spectrum — Dec 31, 2026 15:07 PST

- Captured 2026-12-31T23:07:38Z, aircraft r22-beta2, sampleRate
  16000, fftSize 32768 (16 kHz suggests native Expo app path).
- Estimator: 103.69% married, confidence 0.89, score 13.56 dB vs
  runner-up 8.58 dB. Rotor fit 103.41, engine fit 103.69.
  Engine 2644 rpm, main 529, tail 3385.
- Independent peak cross-checks (peak Hz / Hz-at-100%):
  - main blade-pass ~17.6 Hz (-36.6 dB) => 103.5%
  - engine rotation ~44.1 Hz (-40.1 dB) => 103.8%
  - engine firing ~88.1 Hz (-26.7 dB, strongest peak) => 103.7%
  - firing 2nd ~176.3 Hz (-36.0 dB) => 103.7%
  - tail blade-pass ~112.6 Hz (-40.4 dB) => 103.4%
  - tail 2nd ~225.4 Hz (-44.4 dB) => 103.5%
- Conclusion: engine, main, and tail combs independently agree within
  ~0.4 points at governed RPM, corroborating derived tail constant
  3265 rpm @100% and the 4-cylinder firing comb. R22 profile validated
  at governed RPM on first flight, pending installed-tach comparison.
- Full spectrum JSON is in the Dec 31 15:07 PST message in the
  HeliTach side chat.

## Autorotation spectrum 15:48 PST (48 kHz, phone mic)
- Rotor fit 100.95%, engine fit 72.62%, divergence 28.3, split gain
  1.13 — but split NOT declared: subsystem scores rotor 4.13 /
  engine 4.74 failed the synthetic-calibrated >5 gate. Headline
  showed married 72.68% (engine masquerading as rotor).
- Fix: subsystem gate 5 -> 3.5 (noise ceiling measured 3.70 max over
  600 trials, gain gate >0.9 does the married rejection), plus
  headline-safety tier divergence>10 down to 3.0. Fixture:
  app/test/fixtures/r22-2026-12-31-autorotation.json (byte-exact).
  Now declares split, rotor 100.95 / engine 72.67, conf 0.17 (grey).
