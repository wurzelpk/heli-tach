# Heli Tach first in-helicopter data — 2026-12-28

- Safari would not render the hosted web file (downloaded it instead).
  The same page run as an in-chat HTML widget DID get microphone access
  on wurzel's iPhone and produced a real spectrum in the R44.
- Spectrum snapshot captured 2026-12-28T19:40:03Z (11:40 PST), sampleRate
  48000, fftSize 32768. Full JSON is in the Dec 28 side-chat message at
  11:40 PST (not duplicated here).
- Estimator output: 101.78% — engine 2713, main 407, tail 2421 rpm,
  confidence 0.53, score 7.46 dB vs runner-up 5.54 dB.
- Independent peak cross-checks from the same spectrum:
  - engine firing fundamental ~135.7 Hz => 2714 rpm = 101.84%
  - engine firing 2nd harmonic ~271.3 Hz => 2713 rpm = 101.80%
  - tail blade-pass ~80.6 Hz => 2418 rpm = 101.64% (at assumed 2379 @100%)
  - tail 2nd ~161.1 Hz => 2416 rpm = 101.58%
  - tail 3rd ~242.4 Hz => 2424 rpm = 101.89%
  - main blade-pass peak is bin-resolution-limited (1.46 Hz bins at
    ~13.6 Hz) and not useful alone at this FFT size/sample rate.
- Conclusion: engine and tail combs independently agree within ~0.25
  percentage points, which also validates the derived tail constant
  (2379 rpm @100%) to roughly that accuracy, assuming engine/main
  constants are exact.
- Installed tach comparison (wurzel, Dec 28 16:46 PST): installed tach
  showed 102% to the best of its resolution. Acoustic estimate 101.78%
  is 0.22 points below that — within needle-reading resolution.
  Validated as a backup tach at governed RPM on first flight.
- Tuning notes for v2: engine firing fundamental + 2nd harmonic are the
  strongest peaks (-64 dB); tail harmonics are strong through at least
  the 7th; main blade-pass is weak. Weight accordingly; consider
  downsampling before FFT in the web path for finer low-frequency bins.

## Estimator v2 tuning (2026-12-28, from this spectrum)

- Spectrum saved verbatim as a regression fixture:
  `app/test/fixtures/r44-2026-12-28-1140.json` (1018 [Hz, dB] pairs;
  MD5 verified identical to the pasted message). Reconstructed into FFT
  bins, v1 reproduced 101.783% / confidence 0.533, matching the live
  widget output.
- Weight changes (comb weights only; harmonic frequency decay and maxHz
  caps unchanged — extending tail comb to 1100 Hz scored worse):
  - engine firing 1.15 -> 1.6 (fundamental + 2nd harmonic strongest)
  - tail blade-pass 1.0 -> 1.2 (harmonics strong through ~7th)
  - main blade-pass 0.55 -> 0.25 (weak, bin-limited at 48 kHz/32768)
  - engine rotation 0.5 -> 0.25 (weak)
  Weak combs kept non-zero to avoid overfitting one spectrum at one
  RPM/placement; they still help disambiguate.
- Result on fixture: **101.80%** (engine 2713, main 407, tail 2422),
  confidence **0.64** (was 0.53), score 8.54 dB vs runner-up 5.93 dB.
  Installed tach truth ~102%, so v2 is marginally closer and honestly
  more confident. Web mirror verified in Node: identical output.
- Synthetics (fixed comb amplitudes, decoupled from estimator weights):
  70/90/101.5/108% and knee-damped 90/101.5% all still recovered
  within 0.3 pts; noise-only confidence 0.13. 10/10 tests pass.
- Log export fix: "Download log CSV" in the widget produced no file in
  iPhone Downloads (blob downloads swallowed by widget webview).
  Button is now **Copy log CSV** (clipboard primary, download kept as
  secondary attempt for plain Safari), and the widget persists the log
  via the hatchWidget state bridge every ~5 s and on STOP.

## Full log analysis (received Dec 28 17:26 PST, blah.json)
- 10,447 entries, 11:22:17–12:06:43 PST (44.4 min), ~4 estimates/sec,
  v1 estimator in the widget. Saved as flight-log-2026-12-28.json;
  graph flight-2026-12-28-rpm.png (tools/plot-flight.py).
- Story: noisy pre-start/clutch period (single-% fit invalid while
  engine and rotor are decoupled; ~114% alias artifact ~11:26–11:27),
  idle ~70–75% 11:27–11:31, spool-up to governed ~11:31, then a very
  steady 101.7% gradually drifting to 102.0% by ~11:52 and holding
  to shutdown/stop at 12:06.
- Confident points (conf ≥0.3, n=5,796): median 101.82%.
  High-confidence (≥0.5, n=845): median 101.97%, p10–p90 101.58–102.08%.
- The slow 101.7→102.0 drift is presumably real governor behavior
  (fuel burn / density / collective), not estimator drift — worth
  comparing against installed tach on a future flight.
- Governor override dip ~11:44:35–11:45:00: wurzel confirmed he
  intentionally overrode the governor down to ~98%. The estimator did
  not cleanly track 98% — confidence collapsed (mean ~0.35 → ~0.11,
  confident fraction 60–80% → 5–15%) and estimates scattered low,
  producing the attenuated dip in the rolling median. Likely causes:
  2 s FFT window smearing the transition, continuity prior anchored at
  101.8%, and changed engine harmonics under manual throttle.
  V3 test case: deliberate override on a future flight with spectrum
  snapshots during the dip.
